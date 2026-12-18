(() => {
  "use strict";

  // 查老师站点没有公开的 CSV 静态文件，
  // 直接请求站点的搜索片段与教师页 HTML，并从 API 子域读取评论。
  // 数据源按顺序尝试：官网 chalaoshi.de（需要代理才能直连），
  // 非官方镜像 dahua309.uk（免代理，但每天有转发额度，北京时间 08:00 恢复）。
  const SITE_SOURCES = [
    {
      id: "chalaoshi.de",
      site: "https://chalaoshi.de/",
      api: "https://api.chalaoshi.de/comments/"
    },
    {
      id: "dahua309.uk",
      site: "https://dahua309.uk/",
      api: "https://api.dahua309.uk/comments/"
    }
  ];
  const DEFAULT_REVIEW_LIMIT = 20;

  // 站点有限流：短时间并发多个请求会返回 429，偶发 503。
  // 所有请求改为串行排队并保留间隔，遇到 429/503 自动重试。
  const REQUEST_INTERVAL_MS = 600;
  const REQUEST_MAX_ATTEMPTS = 4;
  const REQUEST_TIMEOUT_MS = 10000;
  const RETRY_BASE_DELAY_MS = 2000;
  const RETRY_MAX_DELAY_MS = 10000;
  const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
  const DETAIL_CACHE_TTL_MS = 60 * 60 * 1000;
  const QUOTA_NOTICE_PATTERN = /今日访问额度已用完|额度已经用完/;

  let requestChain = Promise.resolve();
  let lastRequestFinishedAt = 0;
  let pauseUntil = 0;
  let activeSourceIndex = 0;
  const searchCache = new Map();
  const detailCache = new Map();

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function enqueueRequest(task) {
    const run = requestChain.then(async () => {
      const wait =
        Math.max(lastRequestFinishedAt + REQUEST_INTERVAL_MS, pauseUntil) -
        Date.now();
      if (wait > 0) {
        await sleep(wait);
      }
      try {
        return await task();
      } finally {
        lastRequestFinishedAt = Date.now();
      }
    });
    requestChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function decodeEntities(text) {
    return text
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) =>
        String.fromCodePoint(parseInt(hex, 16))
      )
      .replace(/&#(\d+);/g, (match, dec) =>
        String.fromCodePoint(Number(dec))
      )
      .replace(/&amp;/gi, "&");
  }

  function stripTags(html) {
    return html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, "");
  }

  function cleanText(html) {
    return decodeEntities(stripTags(html))
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanMultiline(html) {
    return decodeEntities(stripTags(html))
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .trim();
  }

  function parseScore(raw) {
    const text = String(raw === undefined || raw === null ? "" : raw).trim();
    if (text === "" || /^n\/?a$/i.test(text)) {
      return null;
    }
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  }

  function currentSource() {
    return SITE_SOURCES[activeSourceIndex];
  }

  async function fetchOnce(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, {
        credentials: "omit",
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  }

  // 对单个地址发请求：网络错误/超时直接抛出（交给上层换数据源），
  // 429/503 按指数退避重试。
  async function requestWithRetry(url) {
    let lastError = null;
    for (let attempt = 1; attempt <= REQUEST_MAX_ATTEMPTS; attempt += 1) {
      let response = null;
      try {
        response = await fetchOnce(url);
      } catch (error) {
        const reason =
          error && error.name === "AbortError"
            ? `请求超时（${REQUEST_TIMEOUT_MS}ms）`
            : (error && error.message) || String(error);
        throw new Error(`请求失败：${reason}`);
      }
      if (response.ok) {
        const text = await response.text();
        if (QUOTA_NOTICE_PATTERN.test(text)) {
          throw new Error("今日访问额度已用完");
        }
        return text;
      }
      lastError = new Error(`加载查老师数据失败：HTTP ${response.status}`);
      if (response.status !== 429 && response.status !== 503) {
        break;
      }
      if (attempt < REQUEST_MAX_ATTEMPTS) {
        const retryAfter = Number(response.headers.get("Retry-After"));
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter, 10) * 1000
            : Math.min(
                RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
                RETRY_MAX_DELAY_MS
              );
        // 触发限流后让队列里后续请求也一起等一会，避免继续撞限流。
        pauseUntil = Math.max(pauseUntil, Date.now() + delay);
        await sleep(delay);
      }
    }
    throw lastError;
  }

  // 依次尝试各个数据源（从上次成功的源开始），成功的源会被记为当前源。
  async function fetchText(buildUrl) {
    return enqueueRequest(async () => {
      const errors = [];
      for (let offset = 0; offset < SITE_SOURCES.length; offset += 1) {
        const index = (activeSourceIndex + offset) % SITE_SOURCES.length;
        const source = SITE_SOURCES[index];
        try {
          const text = await requestWithRetry(buildUrl(source));
          activeSourceIndex = index;
          return { text, source };
        } catch (error) {
          const message = (error && error.message) || String(error);
          errors.push(`${source.id}：${message}`);
        }
      }
      throw new Error(
        errors.length > 0
          ? `加载查老师数据失败（${errors.join("；")}）`
          : "加载查老师数据失败：无可用数据源"
      );
    });
  }

  function parseSearchResults(html) {
    const results = [];
    const chunks = html.split('<div class="item"');
    for (let i = 1; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const idMatch = chunk.match(/\/t\/(\d+)\//);
      const nameMatch = chunk.match(/<h3>([\s\S]*?)<\/h3>/);
      if (idMatch === null || nameMatch === null) {
        continue;
      }
      const collegeMatch = chunk.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      const scoreMatch = chunk.match(/<h2>([\s\S]*?)<\/h2>/);
      results.push({
        id: idMatch[1],
        name: cleanText(nameMatch[1]),
        college: collegeMatch === null ? "" : cleanText(collegeMatch[1]),
        rating: scoreMatch === null ? null : parseScore(cleanText(scoreMatch[1]))
      });
    }
    return results;
  }

  function parseCourses(sectionHtml) {
    const courses = [];
    sectionHtml
      .split('<div class="row">')
      .slice(1)
      .forEach((row) => {
        const nameMatch = row.match(
          /<p class="course_name">([\s\S]*?)<\/p>/
        );
        if (nameMatch === null) {
          return;
        }
        const gpaMatch = row.match(
          /<div class="right">\s*<p>([\s\S]*?)<\/p>/
        );
        let gpa = null;
        let students = null;
        if (gpaMatch !== null) {
          const parts = cleanText(gpaMatch[1]).split("/");
          gpa = parts[0] ? parts[0].trim() : null;
          students = parts[1] ? parts[1].trim() : null;
        }
        courses.push({
          course: cleanText(nameMatch[1]),
          gpa,
          students
        });
      });
    return courses;
  }

  function parseTeacherPage(html) {
    const nameMatch = html.match(
      /<div class="teacher">[\s\S]*?<h3>([\s\S]*?)<\/h3>/
    );
    const teacherStart = html.indexOf('<div class="teacher">');
    const courseStart = html.indexOf('<div class="course-list');
    const commentStart = html.indexOf('<div class="comment">');
    const teacherBlock =
      teacherStart === -1
        ? ""
        : html.slice(
            teacherStart,
            courseStart === -1 ? undefined : courseStart
          );

    const leftMatch = teacherBlock.match(
      /<div class="left">([\s\S]*?)<div class="right">/
    );
    let college = null;
    let rollCallRate = null;
    if (leftMatch !== null) {
      const leftHtml = leftMatch[1];
      const paragraphs = leftHtml.match(/<p[^>]*>[\s\S]*?<\/p>/g) || [];
      for (const paragraph of paragraphs) {
        if (paragraph.includes("cmcinfo")) {
          continue;
        }
        const text = cleanText(paragraph);
        if (text === "") {
          continue;
        }
        const rollCallMatch = text.match(
          /([0-9.]+)%\s*的人认为该老师会点名/
        );
        if (rollCallMatch !== null) {
          rollCallRate = Number(rollCallMatch[1]);
          continue;
        }
        if (college === null) {
          college = text;
        }
      }
    }

    const rightMatch = teacherBlock.match(
      /<div class="right">([\s\S]*)/
    );
    let rating = null;
    let reviewCount = 0;
    if (rightMatch !== null) {
      const rightHtml = rightMatch[1];
      const scoreMatch = rightHtml.match(/<h2>([\s\S]*?)<\/h2>/);
      rating = scoreMatch === null ? null : parseScore(cleanText(scoreMatch[1]));
      const countMatch =
        rightHtml.match(/(\d+)\s*人参与评分/) ||
        rightHtml.match(/(\d+)\s*人参与打分/) ||
        rightHtml.match(/(\d+)\s*人打分/);
      if (countMatch !== null) {
        reviewCount = Number(countMatch[1]) || 0;
      } else if (/尚未收到足够的评分/.test(rightHtml)) {
        reviewCount = 0;
      }
    }

    const courses =
      courseStart === -1
        ? []
        : parseCourses(
            html.slice(
              courseStart,
              commentStart === -1 ? undefined : commentStart
            )
          );

    return {
      name: nameMatch === null ? "" : cleanText(nameMatch[1]),
      college,
      rating,
      reviewCount,
      rollCallRate,
      courses
    };
  }

  function parseComments(html, limit = DEFAULT_REVIEW_LIMIT) {
    const comments = [];
    const blocks = html.split('id="comment-page"').slice(1);
    blocks.forEach((block) => {
      const contentMatch = block.match(
        /<div class="left">\s*<p>([\s\S]*?)<\/p>/
      );
      if (contentMatch === null) {
        return;
      }
      const idMatch = block.match(/id="like_(\d+)"/);
      const dateMatch = block.match(
        /发布于\s*(?:&nbsp;|\s)*([0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2})/
      );
      const countMatch = block.match(
        /class="\d+-count"[^>]*>([\s\S]*?)<\/(?:p|a|span)>/
      );
      const upvotes =
        countMatch === null
          ? 0
          : Number(
              decodeEntities(countMatch[1]).replace(/[^0-9-]/g, "")
            ) || 0;
      comments.push({
        id: idMatch === null ? "" : idMatch[1],
        teacherName: "",
        time: dateMatch === null ? "" : dateMatch[1],
        netUpvotes: upvotes,
        upvotes,
        downvotes: 0,
        content: cleanMultiline(contentMatch[1])
      });
    });

    return comments
      .sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
      .slice(0, limit);
  }

  async function searchTeachers(name) {
    const cached = searchCache.get(name);
    if (cached !== undefined && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
      return cached.results;
    }
    const { text: html } = await fetchText(
      (source) => `${source.site}search?q=${encodeURIComponent(name)}`
    );
    const results = parseSearchResults(html);
    searchCache.set(name, { at: Date.now(), results });
    return results;
  }

  async function fetchTeacherDetail(tid) {
    const cached = detailCache.get(tid);
    if (cached !== undefined && Date.now() - cached.at < DETAIL_CACHE_TTL_MS) {
      return cached.detail;
    }
    const { text: html } = await fetchText(
      (source) => `${source.site}t/${tid}/`
    );
    const detail = parseTeacherPage(html);
    detailCache.set(tid, { at: Date.now(), detail });
    return detail;
  }

  async function fetchReviews(tid, limit = DEFAULT_REVIEW_LIMIT) {
    const { text: html } = await fetchText(
      (source) => `${source.api}${encodeURIComponent(tid)}?sort=time`
    );
    const comments = parseComments(html, limit);
    // 被 Cloudflare 拦截时返回的是挑战页，不含评论结构。
    if (comments.length === 0 && !/comment-page|comment-container/.test(html)) {
      throw new Error("评论接口返回异常（可能被拦截）");
    }
    return comments;
  }

  function teacherToSummary(teacher) {
    return {
      id: teacher.id,
      name: teacher.name,
      college: teacher.college,
      rating: teacher.rating,
      reviewCount:
        teacher.reviewCount === undefined ? null : teacher.reviewCount
    };
  }

  function buildSearchUrl() {
    return currentSource().site;
  }

  function buildResult({
    status,
    confidence,
    name,
    college = null,
    teacher = null,
    candidates = [],
    courses = [],
    reviews = [],
    reviewsUnavailable = false,
    url = null
  }) {
    const result = {
      status,
      confidence,
      name,
      college,
      rating: null,
      reviewCount: null,
      courses,
      reviews,
      reviewsUnavailable,
      url: url || buildSearchUrl(name),
      updatedAt: new Date().toISOString()
    };

    if (teacher !== null) {
      result.college = teacher.college || college;
      result.rating = teacher.rating;
      result.reviewCount = teacher.reviewCount;
    }
    if (candidates.length > 0) {
      result.candidates = candidates;
    }
    return result;
  }

  async function matchTeacher(name, college = null) {
    const searchResults = await searchTeachers(name);
    const candidates = searchResults.filter((teacher) => teacher.name === name);

    if (candidates.length === 0) {
      return {
        status: "not_found",
        confidence: "none",
        selected: null,
        candidates: []
      };
    }

    if (college !== null && college !== "") {
      const collegeMatches = candidates.filter(
        (teacher) => teacher.college === college
      );
      if (collegeMatches.length === 1) {
        return {
          status: "found",
          confidence: "high",
          selected: collegeMatches[0],
          candidates
        };
      }
      if (collegeMatches.length > 1) {
        return {
          status: "ambiguous",
          confidence: "medium",
          selected: null,
          candidates: collegeMatches
        };
      }
      // 提供了学院但没有匹配项时，不自动选择其他学院的同名教师。
      return {
        status: "ambiguous",
        confidence: "medium",
        selected: null,
        candidates
      };
    }

    if (candidates.length === 1) {
      return {
        status: "found",
        confidence: "medium",
        selected: candidates[0],
        candidates
      };
    }

    return {
      status: "ambiguous",
      confidence: "medium",
      selected: null,
      candidates
    };
  }

  async function queryTeacher(name, college = null, options = {}) {
    const match = await matchTeacher(name, college);

    if (match.status === "not_found") {
      return buildResult({
        status: match.status,
        confidence: match.confidence,
        name,
        college
      });
    }

    if (match.status === "ambiguous" || match.selected === null) {
      // 不再逐个拉候选详情页，避免触发站点限流；候选只显示搜索页里的评分。
      const candidates = match.candidates.map(teacherToSummary);
      return buildResult({
        status: match.status,
        confidence: match.confidence,
        name,
        college,
        candidates
      });
    }

    const selected = match.selected;
    let detail = null;
    try {
      detail = await fetchTeacherDetail(selected.id);
    } catch {
      detail = null;
    }

    let reviews = [];
    let reviewsUnavailable = false;
    if (options.includeReviews === true) {
      try {
        reviews = await fetchReviews(selected.id);
      } catch {
        reviewsUnavailable = true;
      }
    }

    return buildResult({
      status: match.status,
      confidence: match.confidence,
      name: detail !== null && detail.name ? detail.name : selected.name,
      college: detail !== null && detail.college
        ? detail.college
        : selected.college,
      teacher: {
        id: selected.id,
        name: selected.name,
        college:
          detail !== null && detail.college
            ? detail.college
            : selected.college,
        rating: detail !== null ? detail.rating : selected.rating,
        reviewCount: detail !== null ? detail.reviewCount : null
      },
      courses: detail !== null ? detail.courses : [],
      reviews,
      reviewsUnavailable,
      url: `${currentSource().site}t/${selected.id}/`
    });
  }

  const api = {
    queryTeacher,
    matchTeacher,
    searchTeachers,
    fetchTeacherDetail,
    fetchReviews,
    parseSearchResults,
    parseTeacherPage,
    parseComments
  };
  const target = typeof globalThis !== "undefined" ? globalThis : self;
  target.ZJUTeacherService = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
