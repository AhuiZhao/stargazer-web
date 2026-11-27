/* =====================================================================
 * Bus · 事件总线（core 层，零依赖）
 * ---------------------------------------------------------------------
 * 事件命名空间约定：
 *   sky:*   星图桥事件    sky:ready / sky:loadfail / sky:identify / sky:status
 *   ble:*   云台链路事件  ble:connected(name) / ble:disconnected / ble:telemetry(t)
 *   cal:*   校准事件      cal:progress / cal:reset / cal:solved
 *   ui:*    用户操作      ui:jog / ui:stop / ui:micToggle / ui:bleConnect
 *                         ui:calMode / ui:calSample / ui:calSolve / ui:calReset / ui:send
 *   drawer:* 设置抽屉     drawer:open
 * 规则：UI 只 emit ui:*，业务逻辑只在 features/main 订阅，UI 不直接调服务层。
 * ===================================================================== */
window.Bus = (function () {
  'use strict';
  const map = {};
  return {
    on (ev, fn) { (map[ev] = map[ev] || []).push(fn); },
    emit (ev, data) {
      (map[ev] || []).forEach(fn => {
        try { fn(data); } catch (e) { console.warn('[Bus]', ev, e); }
      });
    }
  };
})();
