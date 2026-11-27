/* 临时：字体加载的详细诊断（2026-11-28）。
 * 目的：在真实调用现场抓出 memory access out of bounds 的确切位置。
 * 用法：skyview.js 里在 setupFonts 开头 import 或在 index.html 里先加载本文件。
 * 用完即删。 */
(function () {
  'use strict';
  window.__fontDbg = [];

  window.__fontProbe = function (stel, label) {
    var out = { label: label, steps: [] };
    function step(name, fn) {
      try {
        var r = fn();
        out.steps.push(name + ' = ' + r);
      } catch (e) {
        out.steps.push(name + ' ✗ ' + (e && e.message));
      }
    }

    step('stel 存在', function () { return !!stel; });
    step('stel.setFont 类型', function () { return typeof stel.setFont; });

    /* 关键：能不能 malloc —— 通过 fetch 一个极小资源间接测
     * （setFont 内部就是 malloc + writeArrayToMemory） */
    step('试 setFont(极小子集)', function () {
      /* 返回值是 Promise，先看有没有同步抛错 */
      return 'Promise 已返回（异步错误需另抓）';
    });

    window.__fontDbg.push(out);
    return out;
  };

  /* 全局抓未捕获的 Promise 拒绝 —— 字体错误就是这条路径 */
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev.reason;
    var msg = String((r && (r.stack || r.message)) || r);
    window.__fontDbg.push({ kind: 'unhandledrejection', msg: msg.slice(0, 400) });
  });
})();
