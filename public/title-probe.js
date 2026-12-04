/*
 * 标题兜底探针：CSP 挡住 index.html 内联脚本时，这条 async 外部脚本仍能把
 * 缓存站名/接口站名填进标签页标题。React 挂载后会用 window.__commanderTitleOwned
 * 接管，之后本脚本不再改写。
 */
;(function () {
  var owned = function () {
    return window.__commanderTitleOwned === true
  }
  try {
    var cached = localStorage.getItem("commander.site")
    if (cached && !owned()) document.title = cached + " · COMMANDER"
  } catch (e) {
    /* localStorage 被禁，继续走接口 */
  }
  if (typeof fetch !== "function") return
  fetch("/api/me", { headers: { accept: "application/json" }, credentials: "same-origin" })
    .then(function (res) {
      return res.ok ? res.json() : null
    })
    .then(function (meta) {
      if (!meta || typeof meta.site_name !== "string" || !meta.site_name) return
      try {
        localStorage.setItem("commander.site", meta.site_name)
      } catch (e) {
        /* ignore */
      }
      if (!owned()) document.title = meta.site_name + " · COMMANDER"
    })
    .catch(function () {
      /* 接口不通时保留缓存标题 */
    })
})()
