importScripts("teacher-service.js");
importScripts("cache-service.js");

const LOG_PREFIX = "[ZJU Teacher Helper]";
const QUERY_TIMEOUT_MS = 180000;
const REFERER_RULE_ID = 1;
const REFERER_RULE_IDS = [REFERER_RULE_ID, REFERER_RULE_ID + 1];
const REFERER_RULES = [
  { domain: "api.chalaoshi.de", referer: "https://chalaoshi.de/" },
  { domain: "api.dahua309.uk", referer: "https://dahua309.uk/" }
];
const pendingRequests = new Map();

// 查老师评论接口（api.chalaoshi.de / api.dahua309.uk）来自 Cloudflare，
// 直接由扩展发起请求会被拦截，需要通过 declarativeNetRequest 把 Referer 改成对应主站域名。
function ensureCommentsRefererRule() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) {
    return Promise.resolve();
  }
  return chrome.declarativeNetRequest
    .updateDynamicRules({
      removeRuleIds: REFERER_RULE_IDS,
      addRules: REFERER_RULES.map((rule, offset) => ({
        id: REFERER_RULE_ID + offset,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            {
              header: "Referer",
              operation: "set",
              value: rule.referer
            }
          ]
        },
        condition: {
          urlFilter: `||${rule.domain}/`,
          resourceTypes: ["xmlhttprequest", "other"]
        }
      }))
    })
    .catch((error) => {
      console.warn(`${LOG_PREFIX} 设置评论接口 Referer 规则失败`, error);
    });
}

ensureCommentsRefererRule();

chrome.runtime.onInstalled.addListener(() => {
  console.info(`${LOG_PREFIX} Background Service Worker 已安装`);
  ensureCommentsRefererRule();
});

chrome.runtime.onStartup.addListener(() => {
  ensureCommentsRefererRule();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message === null || typeof message !== "object") {
    return;
  }

  if (message.type === "ZJU_TEACHER_HELPER_QUERY") {
    const college = message.college || null;
    const includeReviews = message.includeReviews === true;
    const requestKey = ZJUTeacherCache.cacheKey(
      message.name,
      college,
      includeReviews
    );

    withTimeout(
      ZJUTeacherCache.getCachedTeacherQuery(message.name, college, includeReviews),
      QUERY_TIMEOUT_MS,
      "缓存查询"
    )
      .then((cached) => {
        if (cached !== null) {
          return cached;
        }
        return getOrStartPendingQuery(
          requestKey,
          message.name,
          college,
          includeReviews
        );
      })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }

  if (message.type === "ZJU_TEACHER_HELPER_CLEAR_CACHE") {
    ZJUTeacherCache.clearCache()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
});

function getOrStartPendingQuery(requestKey, name, college, includeReviews) {
  if (pendingRequests.has(requestKey)) {
    return pendingRequests.get(requestKey);
  }

  const pending = withTimeout(
    ZJUTeacherService.queryTeacher(name, college, { includeReviews }),
    QUERY_TIMEOUT_MS,
    "教师查询"
  )
    .then((data) => {
      if (data.status === "found" || data.status === "ambiguous") {
        return ZJUTeacherCache.setCachedTeacherQuery(
          name,
          college,
          includeReviews,
          data
        ).then(() => data);
      }
      return data;
    })
    .finally(() => {
      pendingRequests.delete(requestKey);
    });

  pendingRequests.set(requestKey, pending);
  return pending;
}

function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}超时`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
