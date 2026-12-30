function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildDesignTokenCss(designTokens) {
  const entries = Object.entries(designTokens?.tokens || {});
  if (!entries.length) return "";
  const lines = entries.map(([k, v]) => `  ${k}: ${v};`).join("\n");
  return `:root {\n  color-scheme: light dark;\n${lines}\n}\n`;
}

export function renderBoardHtml({
  appId,
  appName,
  branch,
  hasAppIcon = false,
  designTokens = null,
}) {
  const safeAppName = escapeHtml(appName || appId);
  const safeBranch = escapeHtml(branch);
  const appTokenCss = buildDesignTokenCss(designTokens);
  const appIconHtml = hasAppIcon
    ? '<picture><source srcset="/api/app-icon?theme=dark" media="(prefers-color-scheme: dark)"/><img class="app-icon" src="/api/app-icon" alt=""/></picture>'
    : '<span class="app-icon app-icon-fallback" aria-hidden="true"></span>';
  const miniIconHtml = hasAppIcon
    ? '<picture><source srcset="/api/app-icon?theme=dark" media="(prefers-color-scheme: dark)"/><img class="duo-mini-icon" src="/api/app-icon" alt=""/></picture>'
    : '<span class="duo-mini-icon duo-mini-fallback"></span>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${safeAppName} · Disposabl Canvas</title>
<style>
${appTokenCss}
:root{
  color-scheme:light dark;
  --c-bg:light-dark(#f3f4f6, #0d0f13);
  --c-island:light-dark(rgba(255,255,255,.86), rgba(22,25,32,.86));
  --c-surface:light-dark(#ffffff, #171a22);
  --c-surface-elev:light-dark(#ffffff, #1d212b);
  --c-seg:light-dark(rgba(15,23,42,.055), rgba(255,255,255,.06));
  --c-seg-hover:light-dark(rgba(15,23,42,.09), rgba(255,255,255,.1));
  --c-seg-active:light-dark(#ffffff, #282d3a);
  --c-border:light-dark(rgba(15,23,42,.09), rgba(255,255,255,.09));
  --c-border-strong:light-dark(rgba(15,23,42,.16), rgba(255,255,255,.16));
  --c-ink:var(--foreground, light-dark(#0f172a, #f3f4f6));
  --c-muted:var(--muted-foreground, light-dark(#64748b, #94a3b8));
  --c-primary:var(--ring, var(--primary, #2563eb));
  --c-primary-ink:var(--primary-foreground, #ffffff);
  --c-inspect:#3b82f6;
  --c-success:var(--success, #22c55e);
  --c-warning:var(--warning, #f59e0b);
  --c-danger:var(--destructive, #ef4444);
  --c-radius:var(--radius, 10px);
  --c-font:var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", system-ui, sans-serif);
  --c-mono:var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  --dot:light-dark(rgba(15,23,42,.1), rgba(255,255,255,.08));
  --island-shadow:light-dark(0 1px 2px rgba(15,23,42,.06), 0 8px 28px rgba(15,23,42,.09), 0 2px 6px rgba(0,0,0,.35), 0 12px 32px rgba(0,0,0,.45));
  --seg-shadow:light-dark(0 1px 2px rgba(15,23,42,.08), 0 1px 3px rgba(0,0,0,.45));
  --frame-bg:light-dark(#ffffff, #12141a);
  --bezel:light-dark(#141519, #08090c);
  --bezel-edge:light-dark(rgba(15,23,42,.22), rgba(255,255,255,.15));
  --artboard-shadow:light-dark(0 1px 2px rgba(15,23,42,.05), 0 18px 42px -12px rgba(15,23,42,.14), 0 2px 8px rgba(0,0,0,.35), 0 24px 54px -12px rgba(0,0,0,.6));
}
*{box-sizing:border-box}
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--c-bg);color:var(--c-ink);
  font-family:var(--c-font);font-size:12px;-webkit-font-smoothing:antialiased}
button,input,textarea,select{font-family:inherit;font-size:inherit;color:inherit}

/* Floating Studio Top Bar (3 translucent islands) */
#header{position:fixed;top:12px;left:14px;right:14px;z-index:140;pointer-events:none;
  display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px}
.island{pointer-events:auto;display:inline-flex;align-items:center;gap:6px;height:40px;padding:4px 6px;
  border-radius:12px;background:var(--c-island);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);
  border:1px solid var(--c-border);box-shadow:var(--island-shadow)}
.hdr-left{justify-self:start;max-width:100%;min-width:0}
.hdr-center{justify-self:center}
.hdr-right{justify-self:end}

.island-sep{width:1px;height:18px;background:var(--c-border);margin:0 2px;flex-shrink:0}

.app-brand{display:inline-flex;align-items:center;gap:8px;height:30px;padding:0 8px 0 5px;border-radius:8px;
  text-decoration:none;color:var(--c-ink);cursor:pointer;transition:background .14s ease;min-width:0}
.app-brand:hover{background:var(--c-seg)}
.app-brand:focus-visible{outline:2px solid var(--c-primary);outline-offset:2px}
.app-icon{width:22px;height:22px;border-radius:6px;object-fit:cover;border:1px solid var(--c-border);flex-shrink:0;display:block}
.app-icon-fallback{background:linear-gradient(135deg, var(--c-primary), color-mix(in srgb, var(--c-primary) 55%, #000))}
.app-name{font-weight:600;font-size:13px;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px}
.brand-ext{width:12px;height:12px;color:var(--c-muted);opacity:0;transform:translate(-2px,1px);transition:opacity .14s,transform .14s;flex-shrink:0}
.app-brand:hover .brand-ext{opacity:1;transform:translate(0,0)}

.branch-tag{font-size:10.5px;color:var(--c-muted);padding:3px 7px;border-radius:7px;background:var(--c-seg);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:130px;font-family:var(--c-mono)}

.sandbox-pill{display:none;align-items:center;gap:5px;font-size:11px;font-weight:600;height:26px;padding:0 9px;border-radius:999px;
  background:color-mix(in srgb, var(--c-success) 13%, transparent);color:var(--c-success);border:1px solid color-mix(in srgb, var(--c-success) 32%, transparent);
  white-space:nowrap;cursor:pointer;text-decoration:none;transition:background .12s}
.sandbox-pill.show{display:inline-flex}
.sandbox-pill.paused{background:color-mix(in srgb, var(--c-warning) 16%, transparent);color:var(--c-warning);border-color:color-mix(in srgb, var(--c-warning) 42%, transparent)}
.sandbox-pill.paused:hover{background:color-mix(in srgb, var(--c-warning) 24%, transparent)}
.sandbox-pill.credits{background:color-mix(in srgb, var(--c-danger) 14%, transparent);color:var(--c-danger);border-color:color-mix(in srgb, var(--c-danger) 38%, transparent)}
.sandbox-pill.credits:hover{background:color-mix(in srgb, var(--c-danger) 22%, transparent)}
.sandbox-pill .s-dot{width:6px;height:6px;border-radius:999px;background:currentColor}

/* Segmented Controls */
.seg{display:inline-flex;align-items:center;background:var(--c-seg);padding:2px;border-radius:9px;gap:2px}
.seg button{appearance:none;border:0;background:transparent;color:var(--c-muted);font-weight:500;font-size:11.5px;
  height:28px;padding:0 9px;border-radius:7px;cursor:pointer;white-space:nowrap;transition:color .12s,background .12s,opacity .12s;
  display:inline-flex;align-items:center;justify-content:center;gap:5px;position:relative}
.seg button.icon-btn{width:30px;padding:0}
.seg button.platform-btn{padding:0 8px;min-width:30px}
.seg button.platform-btn .plat-lbl{display:none;font-size:11.5px;letter-spacing:-.01em}
.seg button.platform-btn.active{padding:0 10px}
.seg button.platform-btn.active .plat-lbl{display:inline}
.seg button svg{width:15px;height:15px;display:block;flex-shrink:0}
.seg button:hover:not(:disabled){color:var(--c-ink);background:var(--c-seg-hover)}
.seg button.active{background:var(--c-seg-active);color:var(--c-ink);box-shadow:var(--seg-shadow)}
.seg button.active:hover{background:var(--c-seg-active)}
.seg button:focus-visible{outline:2px solid var(--c-primary);outline-offset:1px}
.seg button:disabled{opacity:.35;cursor:not-allowed}
.seg button.locked{opacity:.58}
.seg button.locked:hover{opacity:1;color:var(--c-ink)}
.seg button .lock-badge{position:absolute;bottom:2px;right:2px;width:11px;height:11px;border-radius:999px;
  background:var(--c-surface);border:1px solid var(--c-border-strong);display:inline-flex;align-items:center;justify-content:center;color:var(--c-muted)}
.seg button .lock-badge svg{width:7px;height:7px}
.seg button .live-dot{position:absolute;top:4px;right:4px;width:5px;height:5px;border-radius:999px;background:var(--c-success)}
.seg button .sync-dot{position:absolute;top:4px;right:4px;width:5px;height:5px;border-radius:999px;background:var(--c-primary);animation:pulse 1s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:.28}50%{opacity:1}}

.btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--c-ink);
  font-weight:500;font-size:11.5px;height:30px;padding:0 10px;border-radius:8px;cursor:pointer;
  display:inline-flex;align-items:center;gap:6px;white-space:nowrap;transition:background .12s,border-color .12s,color .12s;text-decoration:none}
.btn svg{width:14px;height:14px;flex-shrink:0}
.btn:hover:not(:disabled){background:var(--c-seg)}
.btn:focus-visible{outline:2px solid var(--c-primary);outline-offset:2px}
.btn.outline{border-color:var(--c-border)}
.btn.outline:hover:not(:disabled){border-color:var(--c-border-strong);background:var(--c-seg)}
.btn.active{background:var(--c-primary);border-color:var(--c-primary);color:var(--c-primary-ink)}
.btn.active:hover:not(:disabled){background:color-mix(in srgb, var(--c-primary) 90%, #000)}
.btn:disabled{opacity:.5;cursor:wait}
.btn-subtle{color:var(--c-muted);padding:0 7px;height:24px;font-size:11px;border-radius:6px}
.btn-subtle:hover{color:var(--c-ink);background:var(--c-seg)}
.count-badge{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;
  font-size:10px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--c-seg);color:var(--c-muted)}
.count-badge.has-open{background:color-mix(in srgb, var(--c-primary) 16%, transparent);color:var(--c-primary)}

/* User / Role Popover */
.auth-wrap{position:relative;display:inline-flex;align-items:center}
#auth-seg .u-dot{width:6px;height:6px;border-radius:999px;background:var(--c-muted);flex-shrink:0}
#auth-seg button[data-auth="signed-in"].ready .u-dot{background:var(--c-success)}
#auth-seg .u-more{width:24px;padding:0}

#user-menu{position:absolute;top:calc(100% + 10px);right:0;z-index:165;
  width:296px;display:none;flex-direction:column;border-radius:14px;background:var(--c-surface-elev);
  border:1px solid var(--c-border-strong);box-shadow:0 20px 50px rgba(0,0,0,.32);overflow:hidden}
#user-menu.open{display:flex}
.um-hdr{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid var(--c-border);
  font-size:10.5px;font-weight:600;color:var(--c-muted);text-transform:uppercase;letter-spacing:.05em}
.um-list{display:flex;flex-direction:column;padding:6px;gap:2px;max-height:240px;overflow-y:auto}
.um-row{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:9px;cursor:pointer;transition:background .1s}
.um-row:hover{background:var(--c-seg)}
.um-row.active{background:color-mix(in srgb, var(--c-primary) 13%, transparent)}
.um-radio{width:14px;height:14px;border-radius:999px;border:1.5px solid var(--c-border-strong);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.um-row.active .um-radio{border-color:var(--c-primary)}
.um-row.active .um-radio::after{content:'';width:6px;height:6px;border-radius:999px;background:var(--c-primary)}
.um-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.um-name{font-size:12px;font-weight:500;color:var(--c-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.um-sub{font-size:10.5px;color:var(--c-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.um-acts{display:flex;align-items:center;gap:2px;opacity:.65}
.um-row:hover .um-acts{opacity:1}
.um-icon{appearance:none;border:0;background:transparent;color:var(--c-muted);width:24px;height:24px;border-radius:6px;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;font-size:11px}
.um-icon:hover{background:var(--c-seg-active);color:var(--c-ink)}
.um-foot{border-top:1px solid var(--c-border);padding:8px;display:flex;flex-direction:column;gap:7px}
.um-form{display:none;flex-direction:column;gap:7px}
.um-form.open{display:flex}
.um-input{width:100%;height:32px;border-radius:8px;border:1px solid var(--c-border);background:var(--c-bg);
  padding:0 10px;font-size:12px;outline:none}
.um-input:focus{border-color:var(--c-primary)}
.um-hint{font-size:10.5px;color:var(--c-muted);line-height:1.4}
.um-err{font-size:11px;color:var(--c-danger);display:none}

/* Full-Bleed Infinite Studio Canvas */
#viewport{position:fixed;inset:0;overflow:hidden;cursor:grab;
  background:var(--c-bg) radial-gradient(circle,var(--dot) 1px,transparent 1px);background-size:24px 24px}
#viewport.panning{cursor:grabbing}
#viewport.comment-mode{cursor:default}
#viewport.comment-mode .content-stage{cursor:crosshair}
#world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}

/* Elevated Figma Artboards */
.artboard{position:absolute;display:flex;flex-direction:column;gap:9px}
.artboard-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px;height:24px}
.artboard-title-wrap{display:flex;align-items:center;gap:8px;min-width:0}
.artboard-title{font-weight:600;font-size:12.5px;color:var(--c-ink);white-space:nowrap;letter-spacing:-.015em}
.artboard-route{font-size:11px;color:var(--c-muted);opacity:.82;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:250px;font-family:var(--c-mono)}
.dyn-badge{font-size:10px;font-family:var(--c-mono);color:var(--c-primary);background:color-mix(in srgb, var(--c-primary) 12%, transparent);
  border:1px solid color-mix(in srgb, var(--c-primary) 26%, transparent);padding:0 6px;border-radius:999px;line-height:18px;white-space:nowrap}
.state-badge{font-size:10px;font-weight:600;color:var(--c-muted);background:var(--c-seg);border:1px solid var(--c-border);
  padding:0 6px;border-radius:999px;line-height:18px;white-space:nowrap}
.dbl-hint{font-size:10px;color:var(--c-muted);opacity:0;transition:opacity .15s;white-space:nowrap;pointer-events:none}
.artboard:hover .dbl-hint{opacity:.75}
#viewport.comment-mode .dbl-hint{display:none}
.artboard-actions{display:flex;align-items:center;gap:5px;flex-shrink:0}
.state-select{appearance:none;border:1px solid var(--c-border);background:var(--c-surface);color:var(--c-ink);
  font-size:11px;font-weight:500;padding:3px 9px;border-radius:7px;cursor:pointer;max-width:200px;text-overflow:ellipsis}
.state-select:hover{border-color:var(--c-border-strong)}
.state-back{appearance:none;border:1px solid var(--c-border);background:var(--c-surface);color:var(--c-ink);
  font-size:10.5px;font-weight:600;padding:0 8px;border-radius:7px;cursor:pointer;height:22px;display:inline-flex;align-items:center}
.state-back:hover{border-color:var(--c-border-strong);background:var(--c-seg)}

.live-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:10.5px;font-weight:600;
  background:color-mix(in srgb, var(--c-success) 14%, transparent);color:var(--c-success);border:1px solid color-mix(in srgb, var(--c-success) 34%, transparent);white-space:nowrap}
.live-pill .lp-dot{width:6px;height:6px;border-radius:999px;background:var(--c-success);animation:pulse 1.4s ease-in-out infinite}
.update-pill{appearance:none;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:999px;font-size:10.5px;font-weight:600;cursor:pointer;
  background:color-mix(in srgb, var(--c-warning) 16%, transparent);color:var(--c-warning);border:1px solid color-mix(in srgb, var(--c-warning) 42%, transparent);white-space:nowrap}
.update-pill:hover{background:color-mix(in srgb, var(--c-warning) 26%, transparent)}
.artboard.live-active .frame{outline:2px solid var(--c-success);outline-offset:3px}
.live-stage{position:relative;overflow:hidden;background:var(--frame-bg)}
.live-stage iframe{position:absolute;top:0;left:0;border:0;transform-origin:0 0;background:var(--frame-bg)}
.live-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:8px;font-size:11.5px;color:var(--c-muted);background:var(--frame-bg);z-index:2}

.flow-header{position:absolute;display:flex;align-items:center;gap:10px;height:28px}
.flow-name{font-size:14px;font-weight:600;color:var(--c-ink);letter-spacing:-.015em}
.flow-meta{font-size:11px;color:var(--c-muted);font-family:var(--c-mono)}
.flow-arrow{position:absolute;display:flex;align-items:center;justify-content:center;color:var(--c-muted);opacity:.7;pointer-events:none}
.flow-arrow svg{width:24px;height:24px}

.frame{position:relative;overflow:hidden;box-shadow:var(--artboard-shadow);transition:outline-color .15s}
.frame.desktop{border-radius:12px;border:1px solid var(--c-border-strong);background:var(--frame-bg)}
.frame.phone{padding:8px;border-radius:38px;background:var(--bezel);border:1px solid var(--bezel-edge);box-shadow:var(--artboard-shadow), inset 0 0 0 1px rgba(255,255,255,.06)}
.frame.phone.android{border-radius:28px;padding:7px}
.frame.phone.duo{border-radius:26px;padding:8px}
.frame.phone.landscape{border-radius:30px}
.frame.phone.android.landscape{border-radius:24px}
.frame.phone.duo.duo-book,.frame.phone.duo.duo-laptop{border-radius:24px}
.frame.phone .screen-scroll{border-radius:30px}
.frame.phone.android .screen-scroll{border-radius:21px}
.frame.phone.duo .screen-scroll{border-radius:18px}
.frame.phone.landscape .screen-scroll{border-radius:22px}
.frame.phone.duo.duo-book::after{content:'';position:absolute;top:8px;bottom:8px;left:50%;width:1px;background:rgba(255,255,255,.16);box-shadow:0 0 8px rgba(0,0,0,.45);pointer-events:none;z-index:25}
.frame.phone.duo.duo-laptop::after{content:'';position:absolute;left:8px;right:8px;top:50%;height:1px;background:rgba(255,255,255,.16);box-shadow:0 0 8px rgba(0,0,0,.45);pointer-events:none;z-index:25}

.screen-scroll{position:relative;width:100%;overflow-y:auto;overflow-x:hidden;background:var(--frame-bg);scrollbar-width:thin}
.screen-scroll.expanded{overflow:visible}
.content-stage{position:relative;width:100%}
.content-stage img{display:block;width:100%;height:100%;object-fit:fill;user-select:none;-webkit-user-drag:none}
.hotspot{position:absolute;z-index:12;border-radius:5px;cursor:pointer;border:1.5px solid transparent;transition:background .12s,border-color .12s}
.hotspot:hover{background:color-mix(in srgb, var(--c-primary) 16%, transparent);border-color:color-mix(in srgb, var(--c-primary) 75%, transparent)}
.hotspot.state-hotspot:hover{background:color-mix(in srgb, var(--c-success) 16%, transparent);border-color:color-mix(in srgb, var(--c-success) 75%, transparent)}
#viewport.comment-mode .hotspot{pointer-events:none}
.artboard.flash .frame{outline:2.5px solid var(--c-primary);outline-offset:4px}

/* DevTools-Style Element Inspector Overlay (active in Comment mode) */
.inspect-box{position:absolute;z-index:26;pointer-events:none;border-radius:4px;
  border:1.5px solid var(--c-inspect);background:rgba(59,130,246,.14);
  box-shadow:0 0 0 1px rgba(255,255,255,.45) inset;transition:left .05s linear,top .05s linear,width .05s linear,height .05s linear}
.inspect-box.locked{border-color:var(--c-primary);background:rgba(59,130,246,.2);border-width:2px}
.inspect-tag{position:absolute;left:0;top:-24px;display:inline-flex;align-items:center;gap:6px;padding:2px 8px;height:21px;
  border-radius:6px;background:#0f172a;color:#f8fafc;font-family:var(--c-mono);font-size:10.5px;white-space:nowrap;
  box-shadow:0 4px 14px rgba(0,0,0,.35);pointer-events:none;max-width:320px;overflow:hidden;text-overflow:ellipsis}
.inspect-tag.below{top:calc(100% + 4px)}
.inspect-tag .it-sel{color:#60a5fa;font-weight:600}
.inspect-tag .it-dim{color:#94a3b8;font-variant-numeric:tabular-nums}
.inspect-tag .it-lbl{color:#e2e8f0;font-family:var(--c-font);max-width:120px;overflow:hidden;text-overflow:ellipsis}

.pin{position:absolute;transform:translate(-50%,-50%);z-index:22;
  min-width:24px;height:24px;padding:0 6px;border-radius:999px;
  background:var(--c-primary);color:var(--c-primary-ink);font-size:11px;font-weight:700;
  display:inline-flex;align-items:center;justify-content:center;
  border:2px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.32);cursor:pointer;transition:transform .12s ease}
.pin:hover{transform:translate(-50%,-50%) scale(1.1)}
.pin.resolved{background:#64748b;opacity:.65}

/* Bottom Floating Tool Dock (Figma UI3 Style) */
#dock-wrap{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:135;
  display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
#inspect-banner{display:none;align-items:center;gap:8px;padding:5px 12px;border-radius:999px;pointer-events:auto;
  background:#0f172a;color:#f8fafc;border:1px solid rgba(96,165,250,.4);box-shadow:0 8px 24px rgba(0,0,0,.28);font-size:11px;font-weight:500}
#inspect-banner.show{display:inline-flex}
#inspect-banner .ib-dot{width:7px;height:7px;border-radius:999px;background:#60a5fa}
#inspect-banner kbd{font-family:var(--c-mono);font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(255,255,255,.14);color:#e2e8f0}

#dock{pointer-events:auto;display:inline-flex;align-items:center;gap:6px;height:44px;padding:5px 7px;border-radius:14px;
  background:var(--c-island);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);
  border:1px solid var(--c-border);box-shadow:var(--island-shadow)}
#dock .seg button{height:30px;padding:0 11px;gap:6px;font-size:12px}
#dock .seg button.active-inspect{background:var(--c-inspect);color:#fff;box-shadow:0 2px 10px rgba(59,130,246,.38)}
.zoom-group{display:inline-flex;align-items:center;gap:1px}
.zoom-val{min-width:44px;text-align:center;font-weight:600;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--c-muted)}

/* Floating Custom Instant Tooltip */
#tooltip{position:fixed;z-index:260;pointer-events:none;opacity:0;transform:translateY(3px);
  transition:opacity .12s ease,transform .12s ease;max-width:260px;
  padding:6px 10px;border-radius:9px;background:light-dark(#0f172a, #f8fafc);color:light-dark(#f8fafc, #0f172a);
  box-shadow:0 10px 28px rgba(0,0,0,.28);display:flex;flex-direction:column;gap:2px}
#tooltip.show{opacity:1;transform:translateY(0)}
#tooltip .tt-main{font-size:11.5px;font-weight:600;line-height:1.25}
#tooltip .tt-sub{font-size:10.5px;opacity:.75;line-height:1.3}

#toast{position:fixed;top:62px;left:50%;transform:translateX(-50%);z-index:130;
  display:none;align-items:center;gap:8px;padding:6px 13px;border-radius:999px;
  background:var(--c-surface-elev);border:1px solid var(--c-border-strong);box-shadow:0 10px 28px rgba(0,0,0,.22);
  font-size:11.5px;color:var(--c-ink);max-width:min(640px,calc(100vw - 24px))}
#toast.show{display:inline-flex}
#toast.error{border-color:color-mix(in srgb, var(--c-danger) 50%, transparent);color:var(--c-danger)}
.spinner{width:12px;height:12px;border-radius:999px;border:1.8px solid var(--c-border-strong);border-top-color:var(--c-primary);animation:spin .7s linear infinite;flex-shrink:0}
@keyframes spin{to{transform:rotate(360deg)}}

#empty{position:fixed;inset:0;display:none;align-items:center;justify-content:center;pointer-events:none;z-index:20}
#empty.show{display:flex}
.empty-box{pointer-events:auto;text-align:center;padding:26px 30px;border-radius:16px;max-width:400px;
  background:var(--c-surface-elev);border:1px solid var(--c-border);box-shadow:var(--island-shadow)}
.empty-box h3{margin:0 0 6px;font-size:14px;font-weight:600}
.empty-box p{margin:0 0 14px;color:var(--c-muted);line-height:1.45}

/* Floating Comments Drawer */
#drawer{position:fixed;top:62px;right:14px;bottom:14px;width:336px;z-index:145;border-radius:14px;
  background:var(--c-surface-elev);border:1px solid var(--c-border-strong);box-shadow:var(--island-shadow);
  display:none;flex-direction:column;overflow:hidden}
#drawer.open{display:flex}
.drawer-hdr{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--c-border);font-weight:600;font-size:12.5px}
.drawer-tabs{display:flex;gap:4px;padding:8px 12px 0;border-bottom:1px solid var(--c-border)}
.drawer-tab{appearance:none;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--c-muted);
  font-size:11.5px;font-weight:500;padding:6px 10px 8px;cursor:pointer;margin-bottom:-1px}
.drawer-tab.active{color:var(--c-ink);border-bottom-color:var(--c-primary);font-weight:600}
.drawer-body{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:9px}
.c-card{border:1px solid var(--c-border);border-radius:11px;padding:10px 11px;display:flex;flex-direction:column;gap:6px;cursor:pointer;background:var(--c-bg);transition:border-color .12s}
.c-card:hover{border-color:var(--c-border-strong)}
.c-card.resolved{opacity:.6}
.c-card.highlight{border-color:var(--c-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--c-primary) 18%, transparent)}
.c-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--c-muted)}
.c-el-chip{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;padding:2px 7px;border-radius:6px;
  background:color-mix(in srgb, var(--c-inspect) 12%, transparent);color:var(--c-inspect);font-size:10.5px;font-weight:500;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.c-author-badge{font-size:9.5px;font-weight:600;padding:1px 5px;border-radius:999px;background:color-mix(in srgb, var(--c-primary) 14%, transparent);color:var(--c-primary);text-transform:uppercase;letter-spacing:.03em}
.c-body{font-size:12px;line-height:1.45;white-space:pre-wrap}
.c-edit-input{width:100%;min-height:56px;border-radius:8px;border:1px solid var(--c-primary);background:var(--c-surface);color:var(--c-ink);caret-color:var(--c-primary);padding:7px 9px;font-size:12px;line-height:1.4;resize:vertical;outline:none}
.c-edit-hint{font-size:10px;color:var(--c-muted)}
.c-src{font-size:10.5px;color:var(--c-muted);opacity:.78;font-family:var(--c-mono);word-break:break-all}

/* Floating Comment Composer (streamlined: Enter to post, Esc to dismiss) */
#composer{position:fixed;z-index:160;width:308px;display:none;flex-direction:column;gap:7px;
  padding:10px;border-radius:14px;background:var(--c-surface-elev);border:1px solid var(--c-border-strong);
  box-shadow:0 20px 52px rgba(0,0,0,.38)}
#composer.open{display:flex}
.composer-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.composer-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:7px;font-size:11px;font-weight:500;
  background:color-mix(in srgb, var(--c-inspect) 12%, transparent);color:var(--c-inspect);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:252px}
#composer textarea{width:100%;min-height:64px;border-radius:9px;border:1px solid var(--c-border);
  background:var(--c-bg);color:var(--c-ink);caret-color:var(--c-primary);padding:8px 10px;font-size:12.5px;line-height:1.4;resize:vertical;outline:none}
#composer textarea:focus{border-color:var(--c-primary)}
.c-err{font-size:11px;color:var(--c-danger);display:none}
.c-foot{display:flex;align-items:center;justify-content:space-between;gap:8px}
.c-hint{font-size:10.5px;color:var(--c-muted)}

/* Unlock / Resume Mobile Sandbox Modal with 3D iPhone Duo Showcase */
#sandbox-backdrop{position:fixed;inset:0;z-index:200;display:none;align-items:center;justify-content:center;
  background:rgba(0,0,0,.52);backdrop-filter:blur(8px)}
#sandbox-backdrop.open{display:flex}
#sandbox-modal{width:min(460px,calc(100vw - 28px));border-radius:16px;background:var(--c-surface-elev);
  border:1px solid var(--c-border-strong);box-shadow:0 28px 72px rgba(0,0,0,.48);overflow:hidden;display:flex;flex-direction:column}

.duo-hero{position:relative;height:192px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;
  background:radial-gradient(circle at 50% 35%, color-mix(in srgb, var(--c-primary) 16%, var(--c-bg)), var(--c-bg));
  border-bottom:1px solid var(--c-border);overflow:hidden;padding:14px 16px}
.duo-hero-close{position:absolute;top:10px;right:10px;z-index:10}
.duo-stage{position:relative;width:236px;height:132px;perspective:920px;display:flex;align-items:center;justify-content:center}
.duo-device{position:relative;width:206px;height:126px;transform-style:preserve-3d;display:flex;
  animation:duoBody 6.4s cubic-bezier(.22,1,.36,1) infinite}
.duo-half{position:relative;width:103px;height:126px;background:var(--bezel);border:1.5px solid rgba(255,255,255,.16);
  padding:5px;transform-style:preserve-3d;box-shadow:0 16px 36px rgba(0,0,0,.45)}
.duo-left{border-radius:16px 3px 3px 16px;border-right:1px solid rgba(255,255,255,.08);transform-origin:right center;
  animation:duoLeftFold 6.4s cubic-bezier(.22,1,.36,1) infinite}
.duo-right{border-radius:3px 16px 16px 3px;border-left:1px solid rgba(255,255,255,.08);transform-origin:left center;
  animation:duoRightFold 6.4s cubic-bezier(.22,1,.36,1) infinite}
.duo-hinge{position:absolute;left:50%;top:5px;bottom:5px;width:2px;transform:translateX(-50%);z-index:8;
  background:linear-gradient(180deg, rgba(255,255,255,.28), rgba(255,255,255,.06), rgba(255,255,255,.24));
  animation:duoHingeGlow 6.4s ease-in-out infinite}
.duo-screen{position:relative;width:100%;height:100%;background:var(--c-bg);overflow:hidden;display:flex;flex-direction:column;
  padding:10px 8px 8px;gap:6px;border:1px solid color-mix(in srgb, var(--c-border) 70%, transparent)}
.duo-left .duo-screen{border-radius:11px 1px 1px 11px;align-items:center;justify-content:center}
.duo-right .duo-screen{border-radius:1px 11px 11px 1px;justify-content:center}
.duo-island{position:absolute;top:5px;left:50%;transform:translateX(-50%);width:24px;height:4px;border-radius:999px;background:rgba(0,0,0,.65)}
.duo-mini-icon{width:22px;height:22px;border-radius:6px;object-fit:cover;border:1px solid var(--c-border);background:var(--c-surface)}
.duo-mini-fallback{display:inline-block;background:var(--c-primary)}
.duo-mini-title{font-size:9px;font-weight:700;color:var(--c-ink);letter-spacing:-.01em;max-width:82px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.duo-mini-pill{height:12px;width:44px;border-radius:999px;background:var(--c-primary);opacity:.9}
.duo-mini-card{border-radius:6px;background:var(--c-surface);border:1px solid var(--c-border);padding:6px;display:flex;flex-direction:column;gap:4px}
.duo-mini-line{height:4px;border-radius:999px;background:color-mix(in srgb, var(--c-ink) 22%, transparent);width:100%}
.duo-mini-line.short{width:62%;background:color-mix(in srgb, var(--c-primary) 55%, transparent)}
.duo-mini-row{display:flex;gap:4px;margin-top:2px}
.duo-mini-chip{flex:1;height:14px;border-radius:4px;background:var(--c-seg);border:1px solid var(--c-border)}
.duo-posture-tag{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:10.5px;font-weight:600;
  background:var(--c-surface);border:1px solid var(--c-border);color:var(--c-muted)}
.duo-posture-tag .live-p{width:6px;height:6px;border-radius:999px;background:var(--c-primary)}

@keyframes duoBody{
  0%,16%{transform:translateX(-46px) rotateX(8deg) rotateY(-12deg) scale(.94)}
  34%,74%{transform:translateX(0) rotateX(4deg) rotateY(0deg) scale(1)}
  90%,100%{transform:translateX(-46px) rotateX(8deg) rotateY(-12deg) scale(.94)}
}
@keyframes duoLeftFold{0%,100%{transform:rotateY(0deg)}}
@keyframes duoRightFold{
  0%,16%{transform:rotateY(-168deg);filter:brightness(.45)}
  34%,74%{transform:rotateY(-12deg);filter:brightness(1)}
  90%,100%{transform:rotateY(-168deg);filter:brightness(.45)}
}
@keyframes duoHingeGlow{0%,16%{opacity:.25}34%,74%{opacity:1}90%,100%{opacity:.25}}
@media (prefers-reduced-motion:reduce){
  .duo-device,.duo-left,.duo-right,.duo-hinge{animation:none !important}
  .duo-right{transform:rotateY(-10deg)}
}

.sb-body{padding:18px 20px 20px;display:flex;flex-direction:column;gap:12px}
.sb-title{margin:0;font-size:15px;font-weight:600;letter-spacing:-.015em}
.sb-sub{margin:3px 0 0;font-size:12px;color:var(--c-muted);line-height:1.45}
.sb-account-card{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;
  border-radius:10px;background:var(--c-bg);border:1px solid var(--c-border)}
.sb-acct-left{display:flex;align-items:center;gap:8px;min-width:0}
.sb-acct-dot{width:8px;height:8px;border-radius:999px;background:var(--c-muted);flex-shrink:0}
.sb-acct-dot.ok{background:var(--c-success)}
.sb-acct-dot.warn{background:var(--c-warning)}
.sb-acct-title{font-size:12px;font-weight:600;color:var(--c-ink)}
.sb-acct-sub{font-size:11px;color:var(--c-muted);margin-top:1px}
.sb-code-box{display:none;flex-direction:column;gap:8px;padding:12px;border-radius:10px;background:var(--c-bg);border:1px solid var(--c-border)}
.sb-code-box.show{display:flex}
.sb-code{font-family:var(--c-mono);font-size:20px;font-weight:700;letter-spacing:.14em;text-align:center;color:var(--c-ink)}
.sb-link{font-size:11.5px;color:var(--c-primary);word-break:break-all;text-decoration:none;text-align:center}
.sb-link:hover{text-decoration:underline}
.sb-err{font-size:11.5px;color:var(--c-danger);display:none;line-height:1.4;padding:8px 10px;border-radius:8px;
  background:color-mix(in srgb, var(--c-danger) 10%, transparent);border:1px solid color-mix(in srgb, var(--c-danger) 28%, transparent)}
.sb-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:2px;flex-wrap:wrap}
</style>
</head>
<body>
<header id="header">
  <div class="island hdr-left">
    <a id="app-brand" class="app-brand" href="#" target="_blank" rel="noopener" data-tip="Open ${safeAppName}" data-tip-sub="Launch live dev app in a new tab">
      ${appIconHtml}
      <span id="app-name" class="app-name">${safeAppName}</span>
      <svg class="brand-ext" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3.5h5v5M10.5 3.5l-6 6"/></svg>
    </a>
    <span id="branch-tag" class="branch-tag" data-tip="Git branch" data-tip-sub="Active worktree">${safeBranch}</span>
    <button id="sandbox-pill" type="button" class="sandbox-pill" data-tip="Disposabl Mobile Sandbox">
      <span class="s-dot"></span><span id="sandbox-pill-text">Sandbox</span>
    </button>
  </div>

  <div class="island hdr-center">
    <div id="platform-seg" class="seg" role="group" aria-label="Platform"></div>
    <span class="island-sep"></span>
    <div id="theme-seg" class="seg" role="group" aria-label="Theme">
      <button class="icon-btn" data-theme="light" data-tip="Light mode" data-tip-sub="Preview light color scheme" aria-label="Light mode"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="2.7"/><path d="M8 2v1.3M8 12.7V14M2 8h1.3M12.7 8H14M3.8 3.8l.9.9M11.3 11.3l.9.9M12.2 3.8l-.9.9M4.7 11.3l-.9.9"/></svg></button>
      <button class="icon-btn" data-theme="dark" data-tip="Dark mode" data-tip-sub="Preview dark color scheme" aria-label="Dark mode"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12.6 9.8A5.2 5.2 0 0 1 6.2 3.4a5.3 5.3 0 1 0 6.4 6.4Z"/></svg></button>
    </div>
    <div id="orient-seg" class="seg" role="group" aria-label="Orientation" style="display:none"></div>
    <div id="expand-seg" class="seg" role="group" aria-label="Screen height">
      <button id="expand-btn" type="button" class="icon-btn" aria-pressed="false" data-tip="Expand full page height" data-tip-sub="Toggle viewport crop vs full scroll height" aria-label="Expand screens">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2v11.6M5.2 5 8 2.2 10.8 5M5.2 11 8 13.8 10.8 11"/></svg>
      </button>
    </div>
    <span class="island-sep"></span>
    <div class="auth-wrap">
      <div id="auth-seg" class="seg" role="group" aria-label="User state">
        <button type="button" data-auth="signed-out" class="active" data-tip="Signed out" data-tip-sub="Anonymous visitor screens">Signed out</button>
        <button type="button" data-auth="signed-in" data-tip="Signed in" data-tip-sub="Dev-minted authenticated session">
          <span class="u-dot"></span><span id="signed-in-label">Signed in</span>
        </button>
        <button type="button" id="user-more-btn" class="u-more" aria-haspopup="menu" aria-expanded="false" data-tip="Users & roles" data-tip-sub="Switch or create role-based test users">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="width:11px;height:11px"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>
        </button>
      </div>
      <div id="user-menu" role="menu" aria-label="Users and Roles">
        <div class="um-hdr"><span>Users &amp; Roles</span><span id="um-count"></span></div>
        <div id="um-list" class="um-list"></div>
        <div class="um-foot">
          <button id="um-add-toggle" type="button" class="btn outline" style="width:100%;justify-content:center">+ Add role / test user</button>
          <div id="um-form" class="um-form">
            <input id="um-name" class="um-input" type="text" placeholder="Role or name (e.g. Admin, Editor)"/>
            <div class="um-hint">Mints a dev-only session directly in your local Convex deployment — works for Google, Apple, email, or username auth.</div>
            <div id="um-err" class="um-err"></div>
            <div style="display:flex;gap:6px;justify-content:flex-end">
              <button id="um-cancel" type="button" class="btn btn-subtle">Cancel</button>
              <button id="um-auto-btn" type="button" class="btn active">Create test user</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="island hdr-right">
    <button id="flows-btn" class="btn" style="display:none" data-tip="E2E Flows" data-tip-sub="View captured multi-step journeys & edge states">Flows (0)</button>
    <button id="drawer-btn" class="btn" data-tip="Comments panel" data-tip-sub="View all code-linked review pins & copy AI prompt">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6.2L3 14.2V12h-.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/></svg>
      <span>Comments</span>
      <span id="drawer-count" class="count-badge">0</span>
    </button>
    <button id="sync-btn" class="btn outline" data-tip="Refresh screens" data-tip-sub="Recapture changed views (Shift+Click for full refresh)">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.5v2.8h-2.8"/></svg>
      <span id="sync-label">Refresh</span>
    </button>
  </div>
</header>

<div id="toast"><span id="toast-spin" class="spinner" style="display:none"></span><span id="toast-text"></span></div>
<div id="viewport"><div id="world"></div></div>

<div id="empty">
  <div class="empty-box">
    <h3 id="empty-title">Loading screens...</h3>
    <p id="empty-desc">Capturing your active view.</p>
    <button id="empty-sync-btn" class="btn active" style="display:none">Refresh View</button>
  </div>
</div>

<!-- Bottom Floating Figma-style Tool Dock -->
<div id="dock-wrap">
  <div id="inspect-banner">
    <span class="ib-dot"></span>
    <span>Inspect &amp; Comment — hover any element to inspect, click to pin feedback</span>
    <kbd>Esc</kbd>
  </div>
  <div id="dock">
    <div class="seg" role="group" aria-label="Canvas tool">
      <button id="pan-tool-btn" type="button" class="active" data-tip="Pan & Browse (V)" data-tip-sub="Drag to pan · Double-click a screen to interact">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 2.4 6.4 13.2l1.9-3.9 4-1.7-9.1-5.2Z"/></svg>
        <span>Browse</span>
      </button>
      <button id="comment-btn" type="button" data-tip="Inspect & Comment (C)" data-tip-sub="Inspect any div/button and click to drop a code-linked comment">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.2V3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9.5M2.5 8.5l4.8 1.8-1.9.9-.9 2-2-4.7Z"/></svg>
        <span>Comment</span>
      </button>
    </div>
    <span id="dock-copy-sep" class="island-sep" style="display:none"></span>
    <button id="dock-copy-btn" type="button" class="btn active" style="display:none;height:30px" data-tip="Copy open comments for your AI agent" data-tip-sub="Paste directly into your agent chat to review & fix">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>
      <span id="dock-copy-label">Copy 0 Comments</span>
    </button>
    <span class="island-sep"></span>
    <div class="zoom-group">
      <button id="zoom-out" class="btn btn-subtle" data-tip="Zoom out" aria-label="Zoom out">−</button>
      <span id="zoom-val" class="zoom-val">100%</span>
      <button id="zoom-in" class="btn btn-subtle" data-tip="Zoom in" aria-label="Zoom in">+</button>
      <button id="fit-btn" class="btn btn-subtle" data-tip="Fit all screens to viewport">Fit</button>
    </div>
  </div>
</div>

<!-- Floating Custom Instant Tooltip -->
<div id="tooltip" role="tooltip" aria-hidden="true">
  <span id="tt-main" class="tt-main"></span>
  <span id="tt-sub" class="tt-sub"></span>
</div>

<!-- Unlock / Resume Mobile Sandbox Modal -->
<div id="sandbox-backdrop" role="dialog" aria-modal="true" aria-labelledby="sb-title">
  <div id="sandbox-modal">
    <div class="duo-hero">
      <button id="sb-close" type="button" class="btn btn-subtle duo-hero-close" aria-label="Close">✕</button>
      <div class="duo-stage" aria-hidden="true">
        <div class="duo-device">
          <div class="duo-half duo-left">
            <div class="duo-screen">
              <span class="duo-island"></span>
              ${miniIconHtml}
              <span class="duo-mini-title">${safeAppName}</span>
              <span class="duo-mini-pill"></span>
            </div>
          </div>
          <div class="duo-hinge"></div>
          <div class="duo-half duo-right">
            <div class="duo-screen">
              <div class="duo-mini-card">
                <span class="duo-mini-line short"></span>
                <span class="duo-mini-line"></span>
                <div class="duo-mini-row"><span class="duo-mini-chip"></span><span class="duo-mini-chip"></span></div>
              </div>
              <div class="duo-mini-card">
                <span class="duo-mini-line short"></span>
                <span class="duo-mini-line"></span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="duo-posture-tag"><span class="live-p"></span><span>iPhone · iPhone Duo (Folded → Book) · Android</span></div>
    </div>
    <div class="sb-body">
      <div>
        <h3 id="sb-title" class="sb-title">Unlock Mobile Simulators</h3>
        <p id="sb-sub" class="sb-sub">Stream live iPhone, iPhone Duo, and Android simulators from your Disposabl sandbox directly alongside your localhost dev server.</p>
      </div>
      <div id="sb-account-card" class="sb-account-card">
        <div class="sb-acct-left">
          <span id="sb-acct-dot" class="sb-acct-dot"></span>
          <div>
            <div id="sb-acct-title" class="sb-acct-title">Checking Disposabl account...</div>
            <div id="sb-acct-sub" class="sb-acct-sub">Shared login across Canvas, browser &amp; Disposabl CLI</div>
          </div>
        </div>
        <button id="sb-refresh-bal" type="button" class="btn btn-subtle" style="display:none" data-tip="Refresh credit balance">↻</button>
      </div>
      <div id="sb-code-box" class="sb-code-box">
        <div style="font-size:11px;color:var(--c-muted);text-align:center">Approve this code in your browser — stays signed in across CLI &amp; browser:</div>
        <div id="sb-code" class="sb-code"></div>
        <a id="sb-link" class="sb-link" href="#" target="_blank" rel="noreferrer">Open verification page</a>
        <div id="sb-poll-note" style="font-size:11px;color:var(--c-muted);text-align:center">Waiting for approval...</div>
      </div>
      <div id="sb-err" class="sb-err"></div>
      <div class="sb-actions">
        <button id="sb-disconnect" type="button" class="btn outline" style="display:none;margin-right:auto">Disconnect</button>
        <a id="sb-billing-link" class="btn" href="https://www.disposabl.dev/pricing" target="_blank" rel="noreferrer" style="display:none">Add Credits ↗</a>
        <button id="sb-cancel" type="button" class="btn btn-subtle">Not now</button>
        <button id="sb-action" type="button" class="btn active">Connect Mobile Sandbox</button>
      </div>
    </div>
  </div>
</div>

<!-- Floating Comments Side Drawer -->
<aside id="drawer">
  <div class="drawer-hdr">
    <span id="drawer-title">Comments</span>
    <div style="display:flex;gap:4px">
      <button id="copy-prompt-btn" class="btn btn-subtle" data-tip="Copy open comments as a structured AI prompt">Copy AI Prompt</button>
      <button id="drawer-close" class="btn btn-subtle" aria-label="Close comments">✕</button>
    </div>
  </div>
  <div class="drawer-tabs">
    <button id="tab-open" type="button" class="drawer-tab active">Open (0)</button>
    <button id="tab-resolved" type="button" class="drawer-tab">Resolved (0)</button>
  </div>
  <div id="drawer-body" class="drawer-body"></div>
</aside>

<!-- Element-Linked Comment Composer -->
<div id="composer">
  <div class="composer-top">
    <div id="composer-chip" class="composer-chip" style="display:none"></div>
    <button id="composer-cancel" type="button" class="btn btn-subtle" aria-label="Dismiss (Esc)" style="margin-left:auto">✕</button>
  </div>
  <textarea id="composer-text" placeholder="Add a comment…"></textarea>
  <div id="composer-err" class="c-err"></div>
  <div class="c-foot">
    <span class="c-hint">Enter to add · Esc to dismiss</span>
    <button id="composer-save" type="button" class="btn active" style="height:26px;padding:0 10px">Add</button>
  </div>
</div>

<script>
const $=id=>document.getElementById(id);
const vp=$('viewport'),world=$('world');
const systemTheme=()=>window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';

const PLATFORM_LABELS={
  'web-desktop':'Web',
  'web-mobile':'Mobile Web',
  ios:'iPhone',
  'ios-duo':'iPhone Duo',
  android:'Android'
};

const PLATFORM_FULL={
  'web-desktop':'Web · Desktop (1440×900)',
  'web-mobile':'Web · Mobile (390×844)',
  ios:'iPhone 17 Pro · iOS Simulator',
  'ios-duo':'iPhone Duo · Foldable iOS Simulator',
  android:'Pixel 10 · Android Emulator'
};

const PLATFORM_ICONS={
  'web-desktop':'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="8.5" rx="1.5"/><path d="M5.5 13.5h5M8 11v2.5"/></svg>',
  'web-mobile':'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="1.5" width="8" height="13" rx="1.8"/><path d="M4.3 4.6h7.4M6.6 12h2.8"/></svg>',
  ios:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="1.5" width="8" height="13" rx="2.3"/><path d="M6.7 3.4h2.6" stroke-width="1.7"/></svg>',
  'ios-duo':'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M8 2.8v10.4" stroke-dasharray="1.8 1.5"/></svg>',
  android:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10.2a4.5 4.5 0 0 1 9 0v1.6a1.1 1.1 0 0 1-1.1 1.1H4.6a1.1 1.1 0 0 1-1.1-1.1v-1.6Z"/><path d="M5.5 6.4 4.2 4.2M10.5 6.4l1.3-2.2"/><circle cx="6.3" cy="9.6" r=".7" fill="currentColor" stroke="none"/><circle cx="9.7" cy="9.6" r=".7" fill="currentColor" stroke="none"/></svg>'
};

const LOCK_SVG='<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5.5" width="7" height="5" rx="1.2"/><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5"/></svg>';

const ORIENT_META={
  portrait:{
    label:'Portrait',
    sub:'Vertical phone orientation',
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="2" width="7" height="12" rx="1.5"/></svg>'
  },
  landscape:{
    label:'Landscape',
    sub:'Horizontal orientation',
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4.5" width="12" height="7" rx="1.5"/></svg>'
  },
  closed:{
    label:'Closed (Folded)',
    sub:'Cover display posture',
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="2" width="7" height="12" rx="1.6"/><path d="M6.6 2.2v11.6" opacity=".45"/></svg>'
  },
  book:{
    label:'Book (Unfolded)',
    sub:'Full dual-pane display',
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="3" width="12.4" height="10" rx="1.6"/><path d="M8 3.2v9.6"/></svg>'
  },
  laptop:{
    label:'Laptop (Tabletop)',
    sub:'Half-folded hinge posture',
    icon:'<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.4" y="2.4" width="11.2" height="5.4" rx="1.2"/><path d="M1.6 11.8 2.7 7.8h10.6l1.1 4a.9.9 0 0 1-.9 1.1H2.5a.9.9 0 0 1-.9-1.1Z"/></svg>'
  }
};

const S={
  state:null,sig:'',
  viewMode:'screens',
  drawerTab:'open',
  lastScreenRouteSig:'',
  liveCards:new Map(),
  liveArtboards:new Map(),
  platform:'web-desktop',
  theme:systemTheme(),
  orientationByPlatform:{'web-desktop':'landscape','ios-duo':'closed'},
  sessionId:'signed-out',
  lastSignedInId:'signed-in',
  expandAll:false,
  pendingUnlockTarget:null,
  sandboxBusy:false,
  checkingBalance:false,
  loggingIn:false,
  activeState:new Map(),
  commentMode:false,
  savingComment:false,
  autoSyncAttempted:new Set(),
  inFlightKeys:new Set(),
  tx:40,ty:80,scale:0.6,pan:false,px:0,py:0,ox:0,oy:0,
  cardBounds:new Map(),cardEls:new Map(),scrollPositions:new Map(),nodesCache:new Map(),
  pendingPin:null,highlightCommentId:null,editingCommentId:null,lockedInspectEl:null
};

/* Instant Custom Tooltip Engine */
let tipTarget=null;
function showTooltipFor(el){
  const main=el?.getAttribute?.('data-tip');
  if(!main){hideTooltip();return;}
  tipTarget=el;
  const sub=el.getAttribute('data-tip-sub')||'';
  $('tt-main').textContent=main;
  $('tt-sub').textContent=sub;
  $('tt-sub').style.display=sub?'block':'none';
  const tip=$('tooltip');
  tip.classList.add('show');
  const r=el.getBoundingClientRect();
  const tw=tip.offsetWidth||180,th=tip.offsetHeight||36;
  const placeAbove=r.top>innerHeight*0.6;
  const top=placeAbove?Math.max(8,r.top-th-8):Math.min(innerHeight-th-8,r.bottom+8);
  const left=Math.max(10,Math.min(innerWidth-tw-10,r.left+r.width/2-tw/2));
  tip.style.left=left+'px';
  tip.style.top=top+'px';
}
function hideTooltip(){
  tipTarget=null;
  $('tooltip').classList.remove('show');
}
document.addEventListener('pointerover',e=>{
  const el=e.target?.closest?.('[data-tip]');
  if(el)showTooltipFor(el);
});
document.addEventListener('pointerout',e=>{
  if(!tipTarget)return;
  const next=e.relatedTarget?.closest?.('[data-tip]');
  if(next!==tipTarget){
    if(next)showTooltipFor(next);
    else hideTooltip();
  }
});
document.addEventListener('pointerdown',hideTooltip);

const activeTargetSpec=()=>((S.state?.availableTargets||S.state?.manifest?.targets||[]).find(t=>t.id===S.platform))||null;
const activeSessions=()=>S.state?.sessions||S.state?.manifest?.sessions||[
  {id:'signed-out',label:'Signed out',builtin:true,hasSession:true},
  {id:'signed-in',label:'Signed in',builtin:true,autoProvision:true,hasSession:false}
];
const activeSessionObj=()=>activeSessions().find(s=>s.id===S.sessionId)||activeSessions()[0];
const activeOrientation=()=>{
  if(S.platform==='web-desktop')return 'landscape';
  const allowed=activeTargetSpec()?.orientations||(S.platform==='ios-duo'?['closed','book','laptop']:['portrait','landscape']);
  const saved=S.orientationByPlatform[S.platform];
  return saved&&allowed.includes(saved)?saved:allowed[0];
};
const activeVariantKey=()=>{
  const base=S.platform+':'+S.theme+':'+activeOrientation();
  return !S.sessionId||S.sessionId==='signed-out'?base:base+'@'+S.sessionId;
};

function applyXf(){
  world.style.transform='translate('+S.tx+'px,'+S.ty+'px) scale('+S.scale+')';
  const sz=Math.max(14,24*S.scale);
  vp.style.backgroundSize=sz+'px '+sz+'px';
  vp.style.backgroundPosition=(S.tx%sz)+'px '+(S.ty%sz)+'px';
  $('zoom-val').textContent=Math.round(S.scale*100)+'%';
}

function zoomAt(factor,cx,cy){
  const prev=S.scale,next=Math.max(0.12,Math.min(2.2,prev*factor)),r=next/prev;
  S.tx=cx-(cx-S.tx)*r;S.ty=cy-(cy-S.ty)*r;S.scale=next;applyXf();
}

function fitBox(box){
  if(!box)return;
  const dw=$('drawer').classList.contains('open')?350:0;
  const vw=Math.max(240,innerWidth-dw),vh=Math.max(240,innerHeight-132);
  const sc=Math.max(0.14,Math.min(1,Math.min(vw/(box.w+100),vh/(box.h+100))*0.92));
  S.scale=sc;S.tx=(vw-box.w*sc)/2-box.x*sc;S.ty=64+(vh-box.h*sc)/2-box.y*sc;applyXf();
}

function fitAll(){
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const b of S.cardBounds.values()){
    x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.w);y1=Math.max(y1,b.y+b.h);
  }
  if(isFinite(x0))fitBox({x:x0,y:y0,w:x1-x0,h:y1-y0});
}

function showToast(msg,{spinning=false,error=false}={}){
  const t=$('toast');
  if(!msg){t.className='';return;}
  $('toast-spin').style.display=spinning?'inline-block':'none';
  $('toast-text').textContent=msg;
  t.className='show'+(error?' error':'');
}

function cardDisplaySize(v){
  const isDesk=v.target==='web-desktop';
  const isDuo=v.target==='ios-duo';
  const maxW=isDesk
    ?640
    :isDuo
      ?(v.orientation==='closed'?300:580)
      :(v.orientation==='landscape'?520:280);
  const ratio=v.viewportHeight/Math.max(1,v.viewportWidth);
  return {w:maxW,vpH:Math.round(maxW*ratio)};
}

function captureScrollPositions(){
  world.querySelectorAll('.screen-scroll[data-card-key]').forEach(el=>{
    S.scrollPositions.set(el.dataset.cardKey,el.scrollTop);
  });
}

async function fetchNodes(nodesFile){
  if(!nodesFile)return [];
  if(S.nodesCache.has(nodesFile))return S.nodesCache.get(nodesFile);
  try{
    const r=await fetch('/api/objects/'+nodesFile);
    const d=r.ok?await r.json():[];
    S.nodesCache.set(nodesFile,Array.isArray(d)?d:[]);
    return S.nodesCache.get(nodesFile);
  }catch{return [];}
}

function hitTestNodes(nodes,xPx,yPx){
  let best=null,bestArea=Infinity;
  for(const n of nodes){
    const r=n.rect;if(!r)continue;
    if(xPx>=r.x&&xPx<=r.x+r.w&&yPx>=r.y&&yPx<=r.y+r.h){
      const a=r.w*r.h;
      if(a<bestArea){bestArea=a;best=n;}
    }
  }
  return best;
}

function formatNodeTag(el){
  if(!el)return null;
  const rawRole=(el.role||el.tag||'element').toLowerCase();
  const niceRole=rawRole==='a'?'Link':rawRole==='p'?'Text':rawRole==='img'?'Image':rawRole==='svg'?'Icon':rawRole==='div'?'Container':(rawRole.charAt(0).toUpperCase()+rawRole.slice(1));
  const cleanSel=(el.testID?'#'+el.testID:null)||((el.selector&&el.selector.startsWith('#'))?el.selector:null)||niceRole;
  const dim=el.rect?(el.rect.w+'×'+el.rect.h):'';
  const lbl=el.label?(' "'+el.label.slice(0,36)+'"'):'';
  return {sel:cleanSel,dim,lbl,niceRole};
}

function clearInspectOverlays(keepLocked=false){
  world.querySelectorAll('.inspect-box').forEach(el=>{
    if(keepLocked&&el.classList.contains('locked'))return;
    el.remove();
  });
}

function renderInspectBox(stage,node,v,{locked=false}={}){
  stage.querySelectorAll('.inspect-box'+(locked?'':':not(.locked)')).forEach(el=>el.remove());
  if(!node?.rect)return null;
  const r=node.rect;
  const box=document.createElement('div');
  box.className='inspect-box'+(locked?' locked':'');
  const leftPct=(r.x/Math.max(1,v.contentWidth))*100;
  const topPct=(r.y/Math.max(1,v.contentHeight))*100;
  const wPct=(r.w/Math.max(1,v.contentWidth))*100;
  const hPct=(r.h/Math.max(1,v.contentHeight))*100;
  Object.assign(box.style,{left:leftPct+'%',top:topPct+'%',width:wPct+'%',height:hPct+'%'});
  const tag=document.createElement('div');
  tag.className='inspect-tag'+(r.y<34?' below':'');
  const info=formatNodeTag(node);
  const sSpan=document.createElement('span');sSpan.className='it-sel';sSpan.textContent=info.sel;
  const dSpan=document.createElement('span');dSpan.className='it-dim';dSpan.textContent=info.dim;
  tag.append(sSpan,dSpan);
  if(node.label){
    const lSpan=document.createElement('span');lSpan.className='it-lbl';lSpan.textContent='"'+node.label.slice(0,28)+'"';
    tag.append(lSpan);
  }
  box.appendChild(tag);
  stage.appendChild(box);
  return box;
}

function setCommentMode(on){
  S.commentMode=Boolean(on);
  vp.classList.toggle('comment-mode',S.commentMode);
  $('comment-btn').classList.toggle('active-inspect',S.commentMode);
  $('pan-tool-btn').classList.toggle('active',!S.commentMode);
  $('inspect-banner').classList.toggle('show',S.commentMode);
  if(S.commentMode){
    // Prefetch DOM node maps for every visible card so element inspection hover is instant
    for(const c of getActiveCards()){
      if(c.variant?.nodesFile)void fetchNodes(c.variant.nodesFile);
    }
  }else{
    clearInspectOverlays(false);
    closeComposer();
  }
}

function openComposer(clientX,clientY,pin,lockedStage){
  S.pendingPin=pin;
  const el=pin.element;
  const chip=$('composer-chip');
  if(el){
    const info=formatNodeTag(el);
    chip.textContent=info.sel+(info.lbl||'')+(info.dim?' · '+info.dim:'');
    chip.style.display='inline-flex';
  }else{
    chip.textContent=pin.route;
    chip.style.display='inline-flex';
  }
  $('composer-text').value='';
  $('composer-err').style.display='none';
  const c=$('composer');
  c.style.left=Math.min(innerWidth-326,Math.max(14,clientX+14))+'px';
  c.style.top=Math.min(innerHeight-180,Math.max(66,clientY-20))+'px';
  c.classList.add('open');
  $('composer-text').focus();
  if(lockedStage&&el){
    clearInspectOverlays(false);
    S.lockedInspectEl=renderInspectBox(lockedStage,el,{contentWidth:pin.contentWidth,contentHeight:pin.contentHeight},{locked:true});
  }
}
function closeComposer(){
  S.pendingPin=null;
  $('composer').classList.remove('open');
  if(S.lockedInspectEl){S.lockedInspectEl.remove();S.lockedInspectEl=null;}
}

async function refreshSandboxBalance(force=false){
  if(S.checkingBalance)return;
  S.checkingBalance=true;
  renderSandboxModal();
  try{
    const r=await fetch('/api/sandbox/status'+(force?'?refresh=1':''));
    if(r.ok){
      const d=await r.json();
      if(d.sandbox&&S.state)S.state.sandbox=d.sandbox;
    }
  }catch{}finally{
    S.checkingBalance=false;
    if($('sandbox-backdrop').classList.contains('open'))renderSandboxModal();
  }
}

function openSandboxModal(targetId=null){
  S.pendingUnlockTarget=targetId;
  renderSandboxModal();
  $('sandbox-backdrop').classList.add('open');
  void refreshSandboxBalance(false);
}
function closeSandboxModal(){
  S.pendingUnlockTarget=null;
  $('sandbox-backdrop').classList.remove('open');
}

function renderSandboxModal(){
  const sb=S.state?.sandbox||{mode:'localhost',mobileUnlocked:false,connected:false,wasConnected:false,disconnectedReason:null,signedIn:false,billingUrl:'https://www.disposabl.dev/pricing'};
  const errEl=$('sb-err');
  const codeBox=$('sb-code-box');
  const actionBtn=$('sb-action');
  const discBtn=$('sb-disconnect');
  const billingLink=$('sb-billing-link');
  const refreshBtn=$('sb-refresh-bal');
  const dot=$('sb-acct-dot');
  const acctTitle=$('sb-acct-title');
  const acctSub=$('sb-acct-sub');

  const billingHref=sb.billingUrl||'https://www.disposabl.dev/pricing';
  billingLink.href=billingHref;

  const displayErr=sb.error||sb.balanceError||'';
  errEl.style.display=displayErr?'block':'none';
  errEl.textContent=displayErr;

  if(sb.connected){
    $('sb-title').textContent=sb.mode==='sandbox'?'Disposabl Sandbox Active':'Mobile Sandbox Connected';
    $('sb-sub').textContent=sb.mode==='sandbox'
      ?'Running inside your Disposabl sandbox with iPhone, iPhone Duo, and Android simulators enabled automatically.'
      :'Your localhost dev server is tunneled to your Disposabl sandbox. iPhone, iPhone Duo, and Android are unlocked.';
    dot.className='sb-acct-dot ok';
    acctTitle.textContent='Sandbox live'+(sb.credits!==null&&sb.credits!==undefined?' · '+Math.floor(sb.credits)+' credits':'');
    acctSub.textContent=sb.sandboxId?('Sandbox ID: '+sb.sandboxId):'Connected';
    refreshBtn.style.display='none';
    codeBox.classList.remove('show');
    discBtn.style.display=sb.mode==='localhost'?'inline-flex':'none';
    billingLink.style.display='none';
    actionBtn.style.display='inline-flex';
    actionBtn.className='btn active';
    actionBtn.textContent='Done';
    actionBtn.disabled=false;
    return;
  }

  discBtn.style.display='none';
  const isResuming=Boolean(sb.wasConnected&&!sb.connected);
  const targetName=S.pendingUnlockTarget?(PLATFORM_LABELS[S.pendingUnlockTarget]||S.pendingUnlockTarget):'Mobile Simulators';
  $('sb-title').textContent=isResuming?'Resume Mobile Sandbox':('Unlock '+targetName);
  $('sb-sub').textContent=isResuming
    ?'Your Disposabl mobile sandbox disconnected or timed out. Web & Mobile Web stay active locally — click Resume to reconnect mobile simulators.'
    :'Run live iPhone, iPhone Duo, and Android simulators in your Disposabl sandbox, streamed directly from your localhost dev server.';

  if(sb.pendingAuth&&sb.pendingAuth.status==='pending'){
    dot.className='sb-acct-dot warn';
    acctTitle.textContent='Waiting for Disposabl sign-in';
    acctSub.textContent='Approving once signs in Canvas, browser & Disposabl CLI';
    refreshBtn.style.display='none';
    codeBox.classList.add('show');
    $('sb-code').textContent=sb.pendingAuth.code||'';
    $('sb-link').href=sb.pendingAuth.url||'#';
    $('sb-link').textContent=sb.pendingAuth.url||'Open verification page';
    $('sb-poll-note').textContent='Waiting for browser approval...';
    billingLink.style.display='none';
    actionBtn.style.display='inline-flex';
    actionBtn.className='btn active';
    actionBtn.textContent='Open Sign-in Page';
    actionBtn.disabled=false;
    return;
  }

  codeBox.classList.remove('show');

  if(!sb.signedIn){
    dot.className='sb-acct-dot';
    acctTitle.textContent='Not signed in to Disposabl';
    acctSub.textContent='Sign in once — works seamlessly across Canvas, browser & Disposabl CLI';
    refreshBtn.style.display='none';
    billingLink.style.display='none';
    actionBtn.style.display='inline-flex';
    actionBtn.className='btn active';
    actionBtn.textContent=S.sandboxBusy?'Starting Sign-in...':'Sign in with Disposabl';
    actionBtn.disabled=S.sandboxBusy;
    return;
  }

  refreshBtn.style.display='inline-flex';
  refreshBtn.disabled=S.checkingBalance;

  if(S.checkingBalance&&!sb.balanceChecked){
    dot.className='sb-acct-dot';
    acctTitle.textContent='Signed in · Checking credits...';
    acctSub.textContent=sb.origin||'https://www.disposabl.dev';
    billingLink.style.display='none';
    actionBtn.style.display='inline-flex';
    actionBtn.className='btn active';
    actionBtn.textContent='Checking Balance...';
    actionBtn.disabled=true;
    return;
  }

  const outOfCredits=(typeof sb.credits==='number'&&sb.credits<=0)||sb.disconnectedReason==='credits';
  if(outOfCredits){
    $('sb-title').textContent='Out of Disposabl Credits';
    $('sb-sub').textContent='Mobile simulators paused because your credit balance is 0. Top up in Billing, then click Resume. Web & Mobile Web continue working locally.';
    dot.className='sb-acct-dot warn';
    acctTitle.textContent='Signed in · 0 credits remaining';
    acctSub.textContent='Add credits in Billing to resume cloud mobile simulators';
    billingLink.style.display='inline-flex';
    billingLink.className='btn active';
    billingLink.textContent='Go to Billing & Add Credits ↗';
    actionBtn.style.display='inline-flex';
    actionBtn.className='btn outline';
    actionBtn.textContent=S.checkingBalance?'Checking...':'Recheck & Resume';
    actionBtn.disabled=S.checkingBalance;
    return;
  }

  dot.className='sb-acct-dot ok';
  const creditLabel=typeof sb.credits==='number'?(Math.floor(sb.credits).toLocaleString()+' credits available'):'Ready to connect';
  acctTitle.textContent='Signed in · '+creditLabel;
  acctSub.textContent='Shared Disposabl CLI & browser session ('+(sb.origin||'disposabl.dev')+')';
  billingLink.style.display='none';
  billingLink.className='btn';
  actionBtn.style.display='inline-flex';
  actionBtn.className='btn active';
  actionBtn.textContent=(S.sandboxBusy||sb.connecting)
    ?(isResuming?'Resuming Sandbox...':'Connecting Sandbox...')
    :(isResuming?'Resume Mobile Sandbox':'Connect Mobile Sandbox');
  actionBtn.disabled=Boolean(S.sandboxBusy||sb.connecting);
}

async function handleSandboxAction(){
  const sb=S.state?.sandbox||{};
  if(sb.connected){closeSandboxModal();return;}
  if(sb.pendingAuth&&sb.pendingAuth.status==='pending'&&sb.pendingAuth.url){
    window.open(sb.pendingAuth.url,'_blank','noopener');
    return;
  }
  const isOutOfCredits=(sb.signedIn&&typeof sb.credits==='number'&&sb.credits<=0)||sb.disconnectedReason==='credits';
  if(isOutOfCredits){
    await refreshSandboxBalance(true);
    const updated=S.state?.sandbox||{};
    if(typeof updated.credits==='number'&&updated.credits<=0){
      window.open(updated.billingUrl||'https://www.disposabl.dev/pricing','_blank','noopener');
      return;
    }
  }
  S.sandboxBusy=true;
  if(S.state?.sandbox)S.state.sandbox.error=null;
  renderSandboxModal();
  try{
    if(!sb.signedIn){
      const r=await fetch('/api/sandbox/auth/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      const d=await r.json();
      if(d.sandbox&&S.state)S.state.sandbox=d.sandbox;
      if(!r.ok){
        if(S.state)S.state.sandbox={...(S.state.sandbox||{}),error:d.error||'Failed to start Disposabl sign-in.'};
        return;
      }
      if(d.url)window.open(d.url,'_blank','noopener');
      await loadState(false,false);
      return;
    }
    const r=await fetch('/api/sandbox/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:S.theme,sessionId:S.sessionId})});
    const d=await r.json();
    if(d.sandbox&&S.state)S.state.sandbox=d.sandbox;
    if(!r.ok){
      if(S.state)S.state.sandbox={...(S.state.sandbox||{}),error:d.error||'Failed to connect Disposabl sandbox.'};
      return;
    }
    const targetToOpen=S.pendingUnlockTarget;
    closeSandboxModal();
    await loadState(false,false);
    if(targetToOpen){
      S.platform=targetToOpen;
      renderAndEnsureSlice(true);
    }
  }finally{
    S.sandboxBusy=false;
    if($('sandbox-backdrop').classList.contains('open'))renderSandboxModal();
  }
}

async function disconnectSandbox(){
  await fetch('/api/sandbox/disconnect',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});
  closeSandboxModal();
  if(S.platform!=='web-desktop'&&S.platform!=='web-mobile')S.platform='web-desktop';
  await loadState(true,false);
}

function renderControls(){
  const appName=S.state?.manifest?.appName||S.state?.appId||'App';
  const devUrl=S.state?.devUrl||null;
  const brand=$('app-brand');
  brand.href=devUrl||'#';
  brand.setAttribute('data-tip','Open '+appName);
  brand.setAttribute('data-tip-sub',devUrl?(devUrl+' · Open live app in new tab'):'Start & open live app in new tab');

  const targets=S.state?.availableTargets||S.state?.manifest?.targets||[
    {id:'web-desktop',label:'Web',locked:false},{id:'web-mobile',label:'Mobile Web',locked:false}
  ];
  const sb=S.state?.sandbox||{mode:'localhost',mobileUnlocked:false,connected:false,wasConnected:false,disconnectedReason:null};
  const pill=$('sandbox-pill');
  const isDisconnected=Boolean(sb.wasConnected&&!sb.connected&&sb.mode==='localhost');
  const isOutOfCredits=isDisconnected&&((typeof sb.credits==='number'&&sb.credits<=0)||sb.disconnectedReason==='credits');
  pill.className='sandbox-pill'+(sb.connected?' show':isDisconnected?(isOutOfCredits?' show credits':' show paused'):'');
  if(sb.connected){
    $('sandbox-pill-text').textContent=sb.mode==='sandbox'?'Sandbox':'Mobile Sandbox';
    pill.setAttribute('data-tip','Disposabl Mobile Sandbox');
    pill.setAttribute('data-tip-sub','Live · Click to manage or disconnect');
  }else if(isOutOfCredits){
    $('sandbox-pill-text').textContent='Add Credits · Resume Mobile ↗';
    pill.setAttribute('data-tip','Out of Credits');
    pill.setAttribute('data-tip-sub','Top up in Billing to resume mobile simulators');
  }else if(isDisconnected){
    $('sandbox-pill-text').textContent='↻ Resume Mobile';
    pill.setAttribute('data-tip','Mobile Sandbox Paused');
    pill.setAttribute('data-tip-sub','Click to reconnect mobile simulators (Web stays active)');
  }

  const curTarget=targets.find(t=>t.id===S.platform);
  if((!curTarget||curTarget.locked)&&targets.length){
    const unlocked=targets.find(t=>!t.locked)||targets[0];
    S.platform=unlocked.id;
  }

  const syncingKeys=[...new Set([...(S.state?.syncingKeys||[]),...S.inFlightKeys])];
  const pSeg=$('platform-seg');
  pSeg.replaceChildren();
  for(const t of targets){
    const shortLbl=PLATFORM_LABELS[t.id]||t.label||t.id;
    const fullLbl=PLATFORM_FULL[t.id]||shortLbl;
    const b=document.createElement('button');
    const isLocked=Boolean(t.locked);
    const isSyncing=syncingKeys.some(k=>k.startsWith(t.id+':'));
    const isActive=S.platform===t.id&&!isLocked;
    b.className='platform-btn'+(isActive?' active':'')+(isLocked?' locked':'');
    b.dataset.platform=t.id;
    b.setAttribute('aria-label',fullLbl);
    b.setAttribute('data-tip',fullLbl);
    b.setAttribute(
      'data-tip-sub',
      isLocked
        ?(isDisconnected?'Paused — click to resume mobile sandbox':'Locked — click to unlock with Disposabl Sandbox')
        :(isSyncing?'Capturing latest frames...':(isActive?'Active platform':'Click to switch platform'))
    );
    b.innerHTML=(PLATFORM_ICONS[t.id]||'')+'<span class="plat-lbl">'+shortLbl+'</span>';
    if(isLocked){
      const lk=document.createElement('span');lk.className='lock-badge';lk.innerHTML=LOCK_SVG;b.appendChild(lk);
    }else if(isSyncing){
      const d=document.createElement('span');d.className='sync-dot';b.appendChild(d);
    }else if(t.engine==='peach'){
      const d=document.createElement('span');d.className='live-dot';b.appendChild(d);
    }
    b.onclick=()=>{
      if(isLocked){openSandboxModal(t.id);return;}
      if(S.platform===t.id)return;
      exitAllLiveModes({catchUp:true});
      S.platform=t.id;
      renderAndEnsureSlice(true);
    };
    pSeg.appendChild(b);
  }

  $('theme-seg').querySelectorAll('button').forEach(b=>{
    b.classList.toggle('active',b.dataset.theme===S.theme);
  });

  const isWebDesk=S.platform==='web-desktop';
  const oSeg=$('orient-seg');
  if(isWebDesk){
    oSeg.style.display='none';
  }else{
    oSeg.style.display='inline-flex';
    const curOrient=activeOrientation();
    const orientList=activeTargetSpec()?.orientations||(S.platform==='ios-duo'?['closed','book','laptop']:['portrait','landscape']);
    oSeg.replaceChildren();
    for(const ori of orientList){
      const meta=ORIENT_META[ori]||{label:ori,sub:'',icon:ori};
      const b=document.createElement('button');
      b.className='icon-btn'+(curOrient===ori?' active':'');
      b.dataset.orient=ori;
      b.setAttribute('aria-label',meta.label);
      b.setAttribute('data-tip',meta.label);
      if(meta.sub)b.setAttribute('data-tip-sub',meta.sub);
      b.innerHTML=meta.icon;
      oSeg.appendChild(b);
    }
  }

  const expBtn=$('expand-btn');
  expBtn.classList.toggle('active',S.expandAll);
  expBtn.setAttribute('aria-pressed',String(S.expandAll));
  expBtn.setAttribute('data-tip',S.expandAll?'Collapse to viewport height':'Expand full page height');
  expBtn.setAttribute('data-tip-sub',S.expandAll?'Currently showing full scrollable pages':'Show complete vertical page height on all artboards');

  const vk=activeVariantKey();
  const busy=syncingKeys.includes(vk);
  $('sync-btn').disabled=busy;
  $('sync-label').textContent=busy?'Refreshing...':'Refresh';

  const flows=S.state?.flows||S.state?.manifest?.flows||[];
  const flowsBtn=$('flows-btn');
  if(!flows.length&&S.viewMode==='flows')S.viewMode='screens';
  flowsBtn.style.display=flows.length?'inline-flex':'none';
  flowsBtn.classList.toggle('active',S.viewMode==='flows');
  flowsBtn.textContent='Flows ('+flows.length+')';

  renderUserControls();
}

function closeUserMenu(){
  $('user-menu').classList.remove('open');
  $('user-more-btn').setAttribute('aria-expanded','false');
  $('um-form').classList.remove('open');
  $('um-add-toggle').style.display='';
  $('um-err').style.display='none';
}

function renderUserControls(){
  const list=activeSessions();
  if(!list.some(s=>s.id===S.sessionId))S.sessionId='signed-out';
  if(S.sessionId!=='signed-out')S.lastSignedInId=S.sessionId;
  const activeSignedInObj=list.find(s=>s.id===S.lastSignedInId)||list.find(s=>s.id==='signed-in')||list[1];

  const outBtn=$('auth-seg').querySelector('button[data-auth="signed-out"]');
  const inBtn=$('auth-seg').querySelector('button[data-auth="signed-in"]');
  outBtn.classList.toggle('active',S.sessionId==='signed-out');
  inBtn.classList.toggle('active',S.sessionId!=='signed-out');
  inBtn.classList.toggle('ready',Boolean(activeSignedInObj?.hasSession));
  $('signed-in-label').textContent=activeSignedInObj?.label||'Signed in';
  inBtn.setAttribute('data-tip',activeSignedInObj?.label||'Signed in');
  inBtn.setAttribute('data-tip-sub',activeSignedInObj?.email||activeSignedInObj?.role||'Dev-minted authenticated session');

  const extraCount=list.filter(s=>s.id!=='signed-out'&&s.id!=='signed-in').length;
  $('um-count').textContent=extraCount>0?(extraCount+1)+' roles':'Default';

  const container=$('um-list');
  container.replaceChildren();
  for(const s of list){
    const row=document.createElement('div');
    row.className='um-row'+(s.id===S.sessionId?' active':'');
    row.setAttribute('role','menuitemradio');
    row.setAttribute('aria-checked',String(s.id===S.sessionId));
    row.dataset.sessionId=s.id;

    const radio=document.createElement('span');radio.className='um-radio';
    const info=document.createElement('div');info.className='um-info';
    const name=document.createElement('div');name.className='um-name';name.textContent=s.label;
    const sub=document.createElement('div');sub.className='um-sub';
    if(s.id==='signed-out'){
      sub.textContent='Anonymous default view';
    }else if(s.hasSession){
      const authSummary=s.email||s.username||((s.cookieCount||0)+(s.storageKeysCount||0))+' session keys';
      sub.textContent=[s.role,authSummary].filter(Boolean).join(' · ');
    }else{
      sub.textContent='Minted automatically on first switch';
    }
    info.append(name,sub);
    row.append(radio,info);

    if(s.id!=='signed-out'){
      const acts=document.createElement('div');acts.className='um-acts';
      const reBtn=document.createElement('button');reBtn.type='button';reBtn.className='um-icon';
      reBtn.setAttribute('data-tip','Mint fresh dev session');reBtn.setAttribute('aria-label','Refresh '+s.label);
      reBtn.textContent='↻';
      reBtn.onclick=(ev)=>{ev.stopPropagation();void startBrowserLogin({id:s.id,label:s.label,role:s.role,autoCreate:true});};
      acts.append(reBtn);
      if(!s.builtin){
        const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='um-icon';
        delBtn.setAttribute('data-tip','Remove role');delBtn.setAttribute('aria-label','Remove '+s.label);
        delBtn.textContent='✕';
        delBtn.onclick=async(ev)=>{
          ev.stopPropagation();
          const r=await fetch('/api/sessions/'+encodeURIComponent(s.id),{method:'DELETE'});
          if(r.ok){
            if(S.sessionId===s.id)S.sessionId='signed-out';
            if(S.lastSignedInId===s.id)S.lastSignedInId='signed-in';
            await loadState(true,true);
          }
        };
        acts.append(delBtn);
      }
      row.appendChild(acts);
    }

    row.onclick=()=>{
      if(S.sessionId===s.id){closeUserMenu();return;}
      exitAllLiveModes({catchUp:false});
      S.sessionId=s.id;
      if(s.id!=='signed-out')S.lastSignedInId=s.id;
      closeUserMenu();
      renderAndEnsureSlice(false);
    };
    container.appendChild(row);
  }
}

async function startBrowserLogin({id,label,role,loginPath,autoCreate=true}){
  if(S.loggingIn)return;
  S.loggingIn=true;
  $('um-auto-btn').disabled=true;
  $('um-err').style.display='none';
  closeUserMenu();
  showToast('Minting dev session for '+(label||id||'user')+'...',{spinning:true});
  try{
    const r=await fetch('/api/sessions/login',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id,label,role,loginPath,autoCreate})
    });
    const d=await r.json();
    if(!r.ok){
      showToast('Session mint failed: '+(d.error||r.status),{error:true});
      return;
    }
    if(d.session?.id){
      S.sessionId=d.session.id;
      S.lastSignedInId=d.session.id;
      S.autoSyncAttempted.delete(activeVariantKey());
    }
    await loadState(false,true);
  }finally{
    S.loggingIn=false;
    $('um-auto-btn').disabled=false;
  }
}

function renderCommentsDrawer(){
  const comments=S.state?.comments||[];
  const openList=comments.filter(c=>c.status!=='resolved');
  const resolvedList=comments.filter(c=>c.status==='resolved');
  const badge=$('drawer-count');
  badge.textContent=String(openList.length);
  badge.classList.toggle('has-open',openList.length>0);

  // Bottom dock Copy {N} Comment(s) button
  const dockCopy=$('dock-copy-btn');
  const dockSep=$('dock-copy-sep');
  const hasOpen=openList.length>0;
  dockCopy.style.display=hasOpen?'inline-flex':'none';
  dockSep.style.display=hasOpen?'inline-block':'none';
  if(hasOpen&&!dockCopy.dataset.copied){
    $('dock-copy-label').textContent='Copy '+openList.length+' '+(openList.length===1?'Comment':'Comments');
  }

  $('drawer-title').textContent='Comments';
  $('tab-open').textContent='Open ('+openList.length+')';
  $('tab-resolved').textContent='Resolved ('+resolvedList.length+')';
  $('tab-open').classList.toggle('active',S.drawerTab==='open');
  $('tab-resolved').classList.toggle('active',S.drawerTab==='resolved');

  const body=$('drawer-body');
  body.replaceChildren();
  const visible=S.drawerTab==='resolved'?resolvedList:openList;
  if(!visible.length){
    const d=document.createElement('div');
    d.style.cssText='color:var(--c-muted);padding:16px 8px;line-height:1.5;text-align:center';
    d.textContent=S.drawerTab==='resolved'
      ?'No resolved comments yet.'
      :'Click Comment (or press C) in the bottom dock to inspect elements and pin feedback.';
    body.appendChild(d);return;
  }
  visible.forEach((c)=>{
    const idx=comments.indexOf(c);
    const card=document.createElement('div');
    card.dataset.commentId=c.id;
    card.className='c-card'+(c.status==='resolved'?' resolved':'')+(S.highlightCommentId===c.id?' highlight':'');
    const top=document.createElement('div');top.className='c-top';
    const titleWrap=document.createElement('div');titleWrap.style.cssText='display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden';
    const title=document.createElement('strong');title.style.cssText='color:var(--c-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const cUser=c.sessionId&&c.sessionId!=='signed-out'?' · '+(c.sessionLabel||c.sessionId):'';
    title.textContent='#'+(idx+1)+' · '+c.route+' · '+(PLATFORM_LABELS[c.target]||c.target)+cUser;
    titleWrap.append(title);
    if(c.author==='agent'){
      const ab=document.createElement('span');ab.className='c-author-badge';ab.textContent='Agent';
      titleWrap.append(ab);
    }
    const btns=document.createElement('div');btns.style.cssText='display:flex;gap:2px;flex-shrink:0';
    const editBtn=document.createElement('button');editBtn.className='btn btn-subtle';
    editBtn.textContent=S.editingCommentId===c.id?'Done':'Edit';
    editBtn.onclick=(ev)=>{
      ev.stopPropagation();
      S.editingCommentId=S.editingCommentId===c.id?null:c.id;
      renderCommentsDrawer();
    };
    const tog=document.createElement('button');tog.className='btn btn-subtle';
    tog.textContent=c.status==='resolved'?'Reopen':'Resolve';
    tog.onclick=async(ev)=>{
      ev.stopPropagation();
      const r=await fetch('/api/comments/'+c.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:c.status==='resolved'?'open':'resolved'})});
      if(r.ok){S.state.comments=(await r.json()).comments;renderBoard(false);}
    };
    const del=document.createElement('button');del.className='btn btn-subtle';del.textContent='✕';
    del.setAttribute('data-tip','Delete comment');
    del.onclick=async(ev)=>{
      ev.stopPropagation();
      const r=await fetch('/api/comments/'+c.id,{method:'DELETE'});
      if(r.ok){
        if(S.editingCommentId===c.id)S.editingCommentId=null;
        S.state.comments=(await r.json()).comments;
        renderBoard(false);
      }
    };
    btns.append(editBtn,tog,del);top.append(titleWrap,btns);
    card.append(top);

    if(c.element){
      const chip=document.createElement('span');
      chip.className='c-el-chip';
      const info=formatNodeTag(c.element);
      chip.textContent=info.sel+(info.lbl||'');
      card.append(chip);
    }

    if(S.editingCommentId===c.id){
      const ta=document.createElement('textarea');
      ta.className='c-edit-input';
      ta.value=c.body;
      ta.onclick=ev=>ev.stopPropagation();
      const commitEdit=async()=>{
        const nextBody=ta.value.trim();
        S.editingCommentId=null;
        if(!nextBody||nextBody===c.body){renderCommentsDrawer();return;}
        const r=await fetch('/api/comments/'+c.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({body:nextBody})});
        if(r.ok){S.state.comments=(await r.json()).comments;renderBoard(false);}
        else renderCommentsDrawer();
      };
      ta.onkeydown=ev=>{
        if(ev.key==='Escape'){ev.stopPropagation();ev.preventDefault();S.editingCommentId=null;renderCommentsDrawer();}
        else if(ev.key==='Enter'&&!ev.shiftKey){ev.stopPropagation();ev.preventDefault();void commitEdit();}
      };
      ta.onblur=()=>{if(S.editingCommentId===c.id)void commitEdit();};
      const hint=document.createElement('div');hint.className='c-edit-hint';hint.textContent='Enter to save · Esc to cancel';
      card.append(ta,hint);
      queueMicrotask(()=>{ta.focus();ta.selectionStart=ta.value.length;});
    }else{
      const txt=document.createElement('div');txt.className='c-body';txt.textContent=c.body;
      txt.ondblclick=(ev)=>{ev.stopPropagation();S.editingCommentId=c.id;renderCommentsDrawer();};
      card.append(txt);
    }

    const src=document.createElement('div');src.className='c-src';
    src.textContent=[c.sourceFile,c.theme+(c.target==='web-desktop'?'':', '+c.orientation)].filter(Boolean).join(' · ');
    card.append(src);
    card.onclick=()=>{
      if(S.editingCommentId===c.id)return;
      S.viewMode='screens';
      S.platform=c.target;
      S.theme=c.theme;
      if(c.target!=='web-desktop')S.orientationByPlatform[c.target]=c.orientation;
      S.sessionId=c.sessionId||'signed-out';
      if(S.sessionId!=='signed-out')S.lastSignedInId=S.sessionId;
      if(c.screenId&&c.stateId)S.activeState.set(c.screenId,c.stateId);
      S.highlightCommentId=c.id;
      renderBoard(false);
      const cb=S.cardBounds.get(c.screenId+'|'+c.stateId+'|'+c.variantKey);
      if(cb)fitBox(cb);else fitAll();
    };
    body.appendChild(card);
  });
}

function getActiveCards(){
  const manifest=S.state?.manifest;
  if(!manifest?.screens?.length)return [];
  const vk=activeVariantKey();
  const cards=[];
  for(const screen of manifest.screens){
    const allStates=screen.states||[];
    const availableStates=allStates.filter(x=>Boolean(x.variants?.[vk]));
    if(!availableStates.length)continue;
    const wanted=S.activeState.get(screen.id)||availableStates[0].id;
    const st=availableStates.find(x=>x.id===wanted)||availableStates[0];
    const v=st?.variants?.[vk];
    if(v)cards.push({screen,state:st,availableStates,variantKey:vk,variant:v});
  }
  return cards;
}

function attachInspectorHandlers(stage,v,pinMetaBuilder){
  stage.addEventListener('mousemove',async(ev)=>{
    if(!S.commentMode||S.pendingPin)return;
    const rect=stage.getBoundingClientRect();
    const rx=Math.max(0,Math.min(1,(ev.clientX-rect.left)/Math.max(1,rect.width)));
    const ry=Math.max(0,Math.min(1,(ev.clientY-rect.top)/Math.max(1,rect.height)));
    const nodes=await fetchNodes(v.nodesFile);
    if(!S.commentMode||S.pendingPin)return;
    const hit=hitTestNodes(nodes,rx*v.contentWidth,ry*v.contentHeight);
    renderInspectBox(stage,hit,v,{locked:false});
  });
  stage.addEventListener('mouseleave',()=>{
    if(!S.pendingPin)stage.querySelectorAll('.inspect-box:not(.locked)').forEach(el=>el.remove());
  });
  stage.onclick=async(ev)=>{
    if(!S.commentMode)return;
    ev.stopPropagation();
    const rect=stage.getBoundingClientRect();
    const rx=Math.max(0,Math.min(1,(ev.clientX-rect.left)/Math.max(1,rect.width)));
    const ry=Math.max(0,Math.min(1,(ev.clientY-rect.top)/Math.max(1,rect.height)));
    const xPx=rx*v.contentWidth,yPx=ry*v.contentHeight;
    const nodes=await fetchNodes(v.nodesFile);
    const hit=hitTestNodes(nodes,xPx,yPx);
    openComposer(ev.clientX,ev.clientY,pinMetaBuilder({rx,ry,xPx,yPx,hit}),stage);
  };
}

function buildLivePreviewUrl(live){
  if(live.liveKind==='peach'&&live.liveUrl){
    if(!live.reloadSeq)return live.liveUrl;
    const sep=live.liveUrl.includes('?')?'&':'?';
    return live.liveUrl+sep+'_canvas_r='+live.reloadSeq;
  }
  const base=(live.devUrl||'').replace(/[/]+$/,'');
  const path=live.route&&live.route.startsWith('/')?live.route:'/'+(live.route||'');
  if(!live.reloadSeq)return base+path;
  const sep=path.includes('?')?'&':'?';
  return base+path+sep+'_canvas_r='+live.reloadSeq;
}

async function notifyInteractive(payload){
  try{
    await fetch('/api/interactive',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    });
  }catch{}
}

async function enterLiveMode(card){
  const {screen,state,variantKey,variant:v}=card;
  const cardKey=screen.id+'|'+state.id+'|'+variantKey;
  if(S.liveCards.has(cardKey))return;
  const tSpec=activeTargetSpec();
  if(tSpec?.locked){openSandboxModal(v.target);return;}
  let devUrl=S.state?.devUrl||null;
  let liveKind='web';
  let liveUrl=null;
  const isNative=v.target==='ios'||v.target==='ios-duo'||v.target==='android';
  if(!devUrl||isNative){
    showToast('Starting live preview for '+screen.label+'...',{spinning:true});
    try{
      const r=await fetch('/api/dev-server/ensure',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({target:v.target,orientation:v.orientation})
      });
      const d=await r.json();
      if(!r.ok||!d.devUrl){
        showToast('Could not start live preview: '+(d.error||r.status),{error:true});
        return;
      }
      devUrl=d.devUrl;
      liveKind=d.liveKind||'web';
      liveUrl=d.liveUrl||null;
      if(S.state)S.state.devUrl=devUrl;
    }catch{
      showToast('Could not start live preview.',{error:true});
      return;
    }
  }
  const changeCount=S.state?.watcher?.changeCount||0;
  S.liveCards.set(cardKey,{
    cardKey,screenId:screen.id,route:screen.route,target:v.target,
    devUrl,liveKind,liveUrl,frameHash:v.frameHash||'',
    enteredChangeCount:changeCount,hasUpdate:false,reloadSeq:0
  });
  void notifyInteractive({action:'enter',cardKey,screenId:screen.id,route:screen.route,target:v.target});
  renderBoard(false);
  const cb=S.cardBounds.get(cardKey);
  if(cb)fitBox(cb);
}

function applyLiveUpdate(cardKey){
  const live=S.liveCards.get(cardKey);
  if(!live)return;
  live.reloadSeq=(live.reloadSeq||0)+1;
  live.hasUpdate=false;
  live.enteredChangeCount=S.state?.watcher?.changeCount||live.enteredChangeCount;
  const ab=S.liveArtboards.get(cardKey);
  const iframe=ab?.querySelector('iframe.live-iframe');
  if(iframe)iframe.src=buildLivePreviewUrl(live);
  renderBoard(false);
}

function exitLiveMode(cardKey,{catchUp=true}={}){
  const live=S.liveCards.get(cardKey);
  if(!live)return;
  const hadUpdate=Boolean(live.hasUpdate);
  S.liveCards.delete(cardKey);
  const ab=S.liveArtboards.get(cardKey);
  if(ab)ab.remove();
  S.liveArtboards.delete(cardKey);
  void notifyInteractive({action:'exit',cardKey,target:live.target});
  renderBoard(false);
  if(catchUp&&(hadUpdate||getActiveCards().some(c=>c.variant?.stale))){
    void syncActiveSlice(false);
  }
}

function exitAllLiveModes({catchUp=false}={}){
  if(!S.liveCards.size)return;
  let anyUpdated=false;
  for(const [k,live] of S.liveCards.entries()){
    if(live.hasUpdate)anyUpdated=true;
    const ab=S.liveArtboards.get(k);
    if(ab)ab.remove();
  }
  S.liveCards.clear();
  S.liveArtboards.clear();
  void notifyInteractive({action:'clear'});
  if(catchUp&&anyUpdated)void syncActiveSlice(false);
}

function syncLiveHeader(ab,live){
  const acts=ab.querySelector('.live-header-acts');
  if(!acts)return;
  acts.replaceChildren();
  const pill=document.createElement('span');
  pill.className='live-pill';
  pill.innerHTML='<span class="lp-dot"></span>Live';
  acts.appendChild(pill);
  if(live.hasUpdate){
    const upd=document.createElement('button');
    upd.type='button';upd.className='update-pill';
    upd.textContent='Code updated · Apply';
    upd.setAttribute('data-tip','Apply latest changes');
    upd.setAttribute('data-tip-sub','Reload this live preview with the newest code');
    upd.onclick=(ev)=>{ev.stopPropagation();applyLiveUpdate(live.cardKey);};
    acts.appendChild(upd);
  }
  const ex=document.createElement('button');
  ex.type='button';ex.className='state-back';
  ex.textContent='Exit';
  ex.setAttribute('data-tip','Exit live preview (Esc)');
  ex.onclick=(ev)=>{ev.stopPropagation();exitLiveMode(live.cardKey,{catchUp:true});};
  acts.appendChild(ex);
}

function renderFlowsBoard(refit=false){
  const flows=S.state?.flows||S.state?.manifest?.flows||[];
  const comments=S.state?.comments||[];
  if(!flows.length){S.viewMode='screens';renderBoard(refit);return;}
  $('empty').classList.remove('show');
  showToast('');

  let rowY=76;
  const gapX=64,rowGap=88;
  for(const flow of flows){
    const steps=flow.steps||[];
    const fHdr=document.createElement('div');
    fHdr.className='flow-header';
    Object.assign(fHdr.style,{left:'48px',top:rowY+'px'});
    const fName=document.createElement('span');fName.className='flow-name';fName.textContent=flow.name||flow.id;
    const fMeta=document.createElement('span');fMeta.className='flow-meta';fMeta.textContent=steps.length+' step'+(steps.length===1?'':'s')+(flow.source?' · '+flow.source:'');
    const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='btn btn-subtle';delBtn.setAttribute('data-tip','Remove flow');delBtn.textContent='✕';
    delBtn.onclick=async()=>{
      const r=await fetch('/api/flows/'+encodeURIComponent(flow.id),{method:'DELETE'});
      if(r.ok)await loadState(false,false);
    };
    fHdr.append(fName,fMeta,delBtn);
    world.appendChild(fHdr);

    let x=48;
    const cardY=rowY+38;
    let rowMaxH=0;
    for(let i=0;i<steps.length;i++){
      const step=steps[i];
      const v={
        target:step.target||'web-desktop',
        theme:step.theme||'light',
        orientation:step.orientation||'landscape',
        viewportWidth:step.viewportWidth||1440,
        viewportHeight:step.viewportHeight||900,
        contentWidth:step.contentWidth||step.viewportWidth||1440,
        contentHeight:step.contentHeight||step.viewportHeight||900,
        scrollable:Boolean(step.scrollable),
        frameFile:step.frameFile,
        nodesFile:step.nodesFile
      };
      const isDesk=v.target==='web-desktop';
      const sz=cardDisplaySize(v);
      const outerW=isDesk?sz.w:(sz.w+16);
      const isExp=S.expandAll&&v.scrollable;
      const stageH=Math.max(sz.vpH,Math.round(v.contentHeight*(sz.w/Math.max(1,v.contentWidth))));
      const frameH=isExp?stageH:sz.vpH;
      const totalH=frameH+(isDesk?0:16)+33;
      const cardKey='flow:'+flow.id+'|'+step.id;

      const ab=document.createElement('div');
      ab.className='artboard';
      Object.assign(ab.style,{left:x+'px',top:cardY+'px',width:outerW+'px'});

      const hdr=document.createElement('div');hdr.className='artboard-hdr';
      const tw=document.createElement('div');tw.className='artboard-title-wrap';
      const ttl=document.createElement('span');ttl.className='artboard-title';ttl.textContent=(i+1)+'. '+(step.label||step.id);
      const rt=document.createElement('span');rt.className='artboard-route';rt.textContent=step.route||'/';
      tw.append(ttl,rt);
      if(step.stateLabel){
        const sb=document.createElement('span');sb.className='state-badge';sb.textContent=step.stateLabel;
        tw.appendChild(sb);
      }
      hdr.append(tw);

      const frame=document.createElement('div');
      const devCls=isDesk?'desktop':'phone '+(v.target==='android'?'android':v.target==='ios-duo'?'duo duo-'+v.orientation:'ios')+(v.orientation==='landscape'?' landscape':'');
      frame.className='frame '+devCls;
      frame.style.width=outerW+'px';

      const scroller=document.createElement('div');
      scroller.className='screen-scroll'+(isExp?' expanded':'');
      scroller.dataset.cardKey=cardKey;
      scroller.style.height=(isExp?stageH:sz.vpH)+'px';

      const stage=document.createElement('div');
      stage.className='content-stage';
      stage.style.width=sz.w+'px';
      stage.style.height=stageH+'px';
      const img=document.createElement('img');
      img.src='/api/objects/'+v.frameFile;
      img.loading='lazy';
      img.alt=step.label||flow.name;
      stage.appendChild(img);

      const flowScreenId='flow:'+flow.id;
      const flowVk=v.target+':'+v.theme+':'+v.orientation+(step.sessionId&&step.sessionId!=='signed-out'?'@'+step.sessionId:'');
      const matching=comments.map((cm,ci)=>({cm,num:ci+1})).filter(({cm})=>cm.screenId===flowScreenId&&cm.stateId===step.id);
      for(const {cm,num} of matching){
        const pin=document.createElement('div');
        pin.className='pin'+(cm.status==='resolved'?' resolved':'');
        pin.textContent=String(num);
        pin.setAttribute('data-tip','Comment #'+num);
        pin.setAttribute('data-tip-sub',cm.body.slice(0,80));
        pin.style.left=Math.max(3,Math.min(97,(cm.xPct||0)*100))+'%';
        pin.style.top=(v.contentHeight>0?Math.max(2,Math.min(98,(cm.yPx/v.contentHeight)*100)):0)+'%';
        pin.onclick=(ev)=>{
          ev.stopPropagation();
          S.highlightCommentId=cm.id;
          $('drawer').classList.add('open');
          renderCommentsDrawer();
        };
        stage.appendChild(pin);
      }

      attachInspectorHandlers(stage,v,({rx,yPx,hit})=>({
        screenId:flowScreenId,stateId:step.id,variantKey:flowVk,target:v.target,theme:v.theme,
        orientation:v.orientation,sessionId:step.sessionId||'signed-out',sessionLabel:step.sessionId||'Signed out',
        route:step.route||'/',sourceFile:'flow:'+(flow.name||flow.id),
        xPct:rx,yPx,contentWidth:v.contentWidth,contentHeight:v.contentHeight,element:hit
      }));

      scroller.appendChild(stage);
      frame.appendChild(scroller);
      ab.append(hdr,frame);
      world.appendChild(ab);
      S.cardBounds.set(cardKey,{x,y:cardY,w:outerW,h:totalH,route:step.route||'/',screenId:flowScreenId});

      if(i<steps.length-1){
        const arrow=document.createElement('div');
        arrow.className='flow-arrow';
        Object.assign(arrow.style,{left:(x+outerW+18)+'px',top:(cardY+33+Math.round(frameH/2)-12)+'px',width:'28px',height:'24px'});
        arrow.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
        world.appendChild(arrow);
      }

      x+=outerW+gapX;
      rowMaxH=Math.max(rowMaxH,totalH);
    }
    rowY=cardY+rowMaxH+rowGap;
  }
  if(refit)fitAll();
}

function renderBoard(refit=false){
  captureScrollPositions();
  $('app-name').textContent=S.state?.manifest?.appName||S.state?.appId||'Canvas';
  $('branch-tag').textContent=S.state?.branch||'';
  renderControls();
  renderCommentsDrawer();
  if($('sandbox-backdrop').classList.contains('open'))renderSandboxModal();

  if(S.viewMode==='flows'){
    exitAllLiveModes({catchUp:false});
    world.replaceChildren();
    S.cardBounds.clear();
    S.cardEls.clear();
    renderFlowsBoard(refit);
    return;
  }

  const comments=S.state?.comments||[];
  const cards=getActiveCards();
  const activeCardKeySet=new Set(cards.map(c=>c.screen.id+'|'+c.state.id+'|'+c.variantKey));

  for(const [k,ab] of [...S.liveArtboards.entries()]){
    if(!S.liveCards.has(k)||!activeCardKeySet.has(k)){ab.remove();S.liveArtboards.delete(k);}
  }
  for(const child of [...world.children]){
    const lk=child.dataset?.liveCardKey;
    if(!lk||!S.liveCards.has(lk)||!activeCardKeySet.has(lk))child.remove();
  }
  S.cardBounds.clear();
  S.cardEls.clear();

  const vk=activeVariantKey();
  const allSyncKeys=[...new Set([...(S.state?.syncingKeys||[]),...S.inFlightKeys])];
  const activeKeySyncing=allSyncKeys.includes(vk);
  const bgKeys=allSyncKeys.filter(k=>k!==vk);
  const bgSyncing=bgKeys.length>0&&!activeKeySyncing;

  const sliceWarn=S.state?.warningsBySlice?.[vk]?.[0]||null;
  const uSuffix=S.sessionId!=='signed-out'?' · '+(activeSessionObj()?.label||S.sessionId):'';
  if(S.loggingIn||S.state?.loginInProgress){
    showToast('Minting dev signed-in session...',{spinning:true});
  }else if(S.state?.lastSyncError){
    showToast('Refresh error: '+S.state.lastSyncError,{error:true});
  }else if(activeKeySyncing){
    const lbl=(PLATFORM_LABELS[S.platform]||S.platform)+' · '+S.theme+(S.platform==='web-desktop'?'':' · '+activeOrientation())+uSuffix;
    showToast('Refreshing '+lbl+'...',{spinning:true});
  }else if(bgSyncing){
    const bgRaw=bgKeys[0];
    const [base,bgUser]=bgRaw.split('@');
    const bgTarget=base.split(':')[0];
    const bgLabel=(PLATFORM_LABELS[bgTarget]||bgTarget)+(bgUser?' ('+bgUser+')':'');
    showToast('Preparing '+bgLabel+' in background...',{spinning:true});
  }else if(sliceWarn){
    showToast(sliceWarn,{error:false});
  }else{
    showToast('');
  }

  if(!cards.length){
    const lbl=(PLATFORM_LABELS[S.platform]||S.platform)+' · '+S.theme+(S.platform==='web-desktop'?'':' · '+activeOrientation())+uSuffix;
    $('empty-title').textContent=activeKeySyncing?('Refreshing '+lbl+'...'):('No frames for '+lbl);
    $('empty-desc').textContent=activeKeySyncing
      ?(S.sessionId!=='signed-out'?'Minting dev user session & capturing authenticated screens...':'Capturing screens for this view. They will appear automatically.')
      :(sliceWarn||'Click Refresh View to capture this platform, theme, and orientation.');
    $('empty-sync-btn').style.display=activeKeySyncing?'none':'inline-flex';
    $('empty').classList.add('show');
    return;
  }
  $('empty').classList.remove('show');

  const cols=cards.length<=4?cards.length:4;
  const gapX=60,gapY=76;
  let x=48,y=72,rowMaxH=0,col=0;

  for(const c of cards){
    const {screen,state,availableStates,variantKey,variant:v}=c;
    const isDesk=v.target==='web-desktop'||Boolean(v.hasDeviceFrame);
    const sz=cardDisplaySize(v);
    const outerW=isDesk?sz.w:(sz.w+16);
    const cardKey=screen.id+'|'+state.id+'|'+variantKey;
    const live=S.liveCards.get(cardKey)||null;
    const isExp=!live&&S.expandAll&&v.scrollable;
    const stageH=Math.max(sz.vpH,Math.round(v.contentHeight*(sz.w/Math.max(1,v.contentWidth))));
    const frameH=isExp?stageH:sz.vpH;
    const totalH=frameH+(isDesk?0:16)+33;

    if(col>=cols){col=0;x=48;y+=rowMaxH+gapY;rowMaxH=0;}

    if(live){
      const curChangeCount=S.state?.watcher?.changeCount||0;
      if(curChangeCount>live.enteredChangeCount||(v.frameHash&&live.frameHash&&v.frameHash!==live.frameHash)){
        live.hasUpdate=true;
      }
      let ab=S.liveArtboards.get(cardKey);
      if(ab&&ab.isConnected){
        Object.assign(ab.style,{left:x+'px',top:y+'px',width:outerW+'px'});
        syncLiveHeader(ab,live);
      }else{
        ab=document.createElement('div');
        ab.className='artboard live-active';
        ab.dataset.liveCardKey=cardKey;
        Object.assign(ab.style,{left:x+'px',top:y+'px',width:outerW+'px'});

        const hdr=document.createElement('div');hdr.className='artboard-hdr';
        const tw=document.createElement('div');tw.className='artboard-title-wrap';
        const ttl=document.createElement('span');ttl.className='artboard-title';ttl.textContent=screen.label;
        const rt=document.createElement('span');rt.className='artboard-route';rt.textContent=screen.route;
        tw.append(ttl,rt);
        const acts=document.createElement('div');acts.className='artboard-actions live-header-acts';
        hdr.append(tw,acts);

        const frame=document.createElement('div');
        const devCls=isDesk?'desktop':'phone '+(v.target==='android'?'android':v.target==='ios-duo'?'duo duo-'+v.orientation:'ios')+(v.orientation==='landscape'?' landscape':'');
        frame.className='frame '+devCls;
        frame.style.width=outerW+'px';

        const liveStage=document.createElement('div');
        liveStage.className='live-stage';
        liveStage.style.width=sz.w+'px';
        liveStage.style.height=sz.vpH+'px';
        if(!isDesk){
          liveStage.style.borderRadius=v.target==='android'?'21px':v.target==='ios-duo'?'18px':(v.orientation==='landscape'?'22px':'30px');
        }

        const loader=document.createElement('div');
        loader.className='live-loading';
        loader.innerHTML='<span class="spinner"></span><span>Loading live '+screen.route+'...</span>';
        liveStage.appendChild(loader);

        const iframe=document.createElement('iframe');
        iframe.className='live-iframe';
        const vpW=Math.max(320,v.viewportWidth||1440);
        const vpH=Math.max(320,v.viewportHeight||900);
        iframe.style.width=vpW+'px';
        iframe.style.height=vpH+'px';
        iframe.style.transform='scale('+(sz.w/vpW)+')';
        iframe.setAttribute('title','Live interactive '+screen.label);
        iframe.onload=()=>{loader.remove();};
        iframe.src=buildLivePreviewUrl(live);
        liveStage.appendChild(iframe);

        frame.appendChild(liveStage);
        ab.append(hdr,frame);
        world.appendChild(ab);
        S.liveArtboards.set(cardKey,ab);
        syncLiveHeader(ab,live);
      }

      S.cardBounds.set(cardKey,{x,y,w:outerW,h:totalH,route:screen.route,screenId:screen.id});
      S.cardEls.set(screen.route,ab);
      x+=outerW+gapX;
      rowMaxH=Math.max(rowMaxH,totalH);
      col++;
      continue;
    }

    const ab=document.createElement('div');
    ab.className='artboard';
    Object.assign(ab.style,{left:x+'px',top:y+'px',width:outerW+'px'});

    const hdr=document.createElement('div');hdr.className='artboard-hdr';
    const tw=document.createElement('div');tw.className='artboard-title-wrap';
    const ttl=document.createElement('span');ttl.className='artboard-title';ttl.textContent=screen.label;
    const rt=document.createElement('span');rt.className='artboard-route';rt.textContent=screen.route;
    rt.setAttribute('data-tip',screen.route);
    rt.setAttribute('data-tip-sub',screen.sourceFile||'');
    tw.append(ttl,rt);
    if(screen.dynamicPattern){
      const db=document.createElement('span');
      db.className='dyn-badge';
      db.textContent=screen.dynamicPattern;
      db.setAttribute('data-tip','Dynamic route '+screen.dynamicPattern);
      db.setAttribute('data-tip-sub',screen.discoveredFrom?('Auto-discovered from '+screen.discoveredFrom):'Crawled dynamic route');
      tw.appendChild(db);
    }

    const acts=document.createElement('div');acts.className='artboard-actions';
    if(availableStates.length>1){
      if(state.id!=='default'){
        const back=document.createElement('button');
        back.type='button';back.className='state-back';back.textContent='← Default';
        back.setAttribute('data-tip','Return to default state');
        back.onclick=()=>{S.activeState.set(screen.id,'default');renderBoard(false);};
        acts.appendChild(back);
      }
      const sel=document.createElement('select');sel.className='state-select';
      sel.setAttribute('data-tip',availableStates.length+' UI states captured');
      sel.setAttribute('data-tip-sub','Switch between default and probed states');
      for(const sOpt of availableStates){
        const o=document.createElement('option');o.value=sOpt.id;o.textContent=sOpt.label||sOpt.id;
        if(sOpt.id===state.id)o.selected=true;
        sel.appendChild(o);
      }
      sel.onchange=()=>{S.activeState.set(screen.id,sel.value);renderBoard(false);};
      acts.appendChild(sel);
    }else{
      const hint=document.createElement('span');
      hint.className='dbl-hint';
      hint.textContent='Double-click to interact';
      acts.appendChild(hint);
    }
    hdr.append(tw,acts);

    const frame=document.createElement('div');
    const devCls=isDesk?'desktop':'phone '+(v.target==='android'?'android':v.target==='ios-duo'?'duo duo-'+v.orientation:'ios')+(v.orientation==='landscape'?' landscape':'');
    frame.className='frame '+devCls;
    frame.style.width=outerW+'px';
    frame.ondblclick=(ev)=>{
      if(S.commentMode)return;
      ev.stopPropagation();
      void enterLiveMode(c);
    };

    const scroller=document.createElement('div');
    scroller.className='screen-scroll'+(isExp?' expanded':'');
    scroller.dataset.cardKey=cardKey;
    scroller.style.height=(isExp?stageH:sz.vpH)+'px';
    scroller.addEventListener('wheel',(ev)=>{
      if(isExp||!v.scrollable||ev.ctrlKey||ev.metaKey)return;
      if(Math.abs(ev.deltaY)<Math.abs(ev.deltaX))return;
      const canUp=ev.deltaY<0&&scroller.scrollTop>0;
      const canDown=ev.deltaY>0&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight-1;
      if(canUp||canDown)ev.stopPropagation();
    },{passive:true});

    const stage=document.createElement('div');
    stage.className='content-stage';
    stage.style.width=sz.w+'px';
    stage.style.height=stageH+'px';
    const img=document.createElement('img');
    img.src='/api/objects/'+v.frameFile;
    img.loading='lazy';
    img.alt=screen.label;
    stage.appendChild(img);

    const matching=comments.map((cm,i)=>({cm,num:i+1})).filter(({cm})=>cm.screenId===screen.id&&cm.stateId===state.id&&cm.variantKey===variantKey);
    for(const {cm,num} of matching){
      const pin=document.createElement('div');
      pin.className='pin'+(cm.status==='resolved'?' resolved':'');
      pin.textContent=String(num);
      pin.setAttribute('data-tip','Comment #'+num);
      pin.setAttribute('data-tip-sub',cm.body.slice(0,90));
      pin.style.left=Math.max(3,Math.min(97,(cm.xPct||0)*100))+'%';
      pin.style.top=(v.contentHeight>0?Math.max(2,Math.min(98,(cm.yPx/v.contentHeight)*100)):0)+'%';
      pin.onclick=(ev)=>{
        ev.stopPropagation();
        S.highlightCommentId=cm.id;
        S.drawerTab=cm.status==='resolved'?'resolved':'open';
        $('drawer').classList.add('open');
        renderCommentsDrawer();
        $('drawer-body').querySelector('[data-comment-id="'+cm.id+'"]')?.scrollIntoView({block:'nearest',behavior:'smooth'});
      };
      stage.appendChild(pin);
    }

    attachInspectorHandlers(stage,v,({rx,yPx,hit})=>{
      const curSess=activeSessionObj();
      return {
        screenId:screen.id,stateId:state.id,variantKey,target:v.target,theme:v.theme,
        orientation:v.orientation,sessionId:S.sessionId,sessionLabel:curSess?.label||'Signed out',
        route:screen.route,sourceFile:screen.sourceFile,
        xPct:rx,yPx,contentWidth:v.contentWidth,contentHeight:v.contentHeight,element:hit
      };
    });

    scroller.appendChild(stage);
    frame.appendChild(scroller);
    ab.append(hdr,frame);
    world.appendChild(ab);
    if(S.scrollPositions.has(cardKey))scroller.scrollTop=S.scrollPositions.get(cardKey);

    S.cardBounds.set(cardKey,{x,y,w:outerW,h:totalH,route:screen.route,screenId:screen.id});
    S.cardEls.set(screen.route,ab);

    if(state.id==='default'&&availableStates.length>1){
      for(const ps of availableStates){
        if(ps.id==='default'||!ps.triggerRect)continue;
        const r=ps.triggerRect;
        const shs=document.createElement('div');
        shs.className='hotspot state-hotspot';
        shs.setAttribute('data-tip','Preview '+(ps.label||ps.id));
        shs.setAttribute('data-tip-sub','Click to open captured UI state');
        shs.style.left=(r.x/Math.max(1,v.contentWidth)*100)+'%';
        shs.style.top=(r.y/Math.max(1,v.contentHeight)*100)+'%';
        shs.style.width=(r.w/Math.max(1,v.contentWidth)*100)+'%';
        shs.style.height=(r.h/Math.max(1,v.contentHeight)*100)+'%';
        shs.onclick=(ev)=>{
          if(S.commentMode)return;
          ev.stopPropagation();
          S.activeState.set(screen.id,ps.id);
          renderBoard(false);
        };
        stage.appendChild(shs);
      }
    }

    if(v.nodesFile){
      const routeSet=new Set((S.state?.manifest?.screens||[]).map(s=>s.route));
      fetchNodes(v.nodesFile).then(nodes=>{
        if(!stage.isConnected)return;
        for(const n of nodes){
          if(!n?.targetRoute||n.targetRoute===screen.route||!routeSet.has(n.targetRoute)||!n.rect)continue;
          const hs=document.createElement('div');
          hs.className='hotspot';
          hs.setAttribute('data-tip',(n.label||'Link')+' → '+n.targetRoute);
          hs.setAttribute('data-tip-sub','Click to jump to screen');
          hs.style.left=(n.rect.x/Math.max(1,v.contentWidth)*100)+'%';
          hs.style.top=(n.rect.y/Math.max(1,v.contentHeight)*100)+'%';
          hs.style.width=(n.rect.w/Math.max(1,v.contentWidth)*100)+'%';
          hs.style.height=(n.rect.h/Math.max(1,v.contentHeight)*100)+'%';
          hs.onclick=(ev)=>{
            if(S.commentMode)return;
            ev.stopPropagation();
            navigateToRoute(n.targetRoute);
          };
          stage.appendChild(hs);
        }
      });
    }

    x+=outerW+gapX;
    rowMaxH=Math.max(rowMaxH,totalH);
    col++;
  }

  if(refit)fitAll();
}

function navigateToRoute(route){
  for(const b of S.cardBounds.values()){
    if(b.route===route){
      fitBox(b);
      const el=S.cardEls.get(route);
      if(el){
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        setTimeout(()=>el.classList.remove('flash'),900);
      }
      return;
    }
  }
}

async function syncActiveSlice(fresh=false){
  const vk=activeVariantKey();
  if(S.inFlightKeys.has(vk))return;
  const reqPlatform=S.platform,reqTheme=S.theme,reqOrient=activeOrientation(),reqSession=S.sessionId;
  const isFirstWeb=S.autoSyncAttempted.size===0&&reqPlatform==='web-desktop';
  S.inFlightKeys.add(vk);
  S.autoSyncAttempted.add(vk);
  renderBoard(false);
  try{
    const r=await fetch('/api/sync',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        fresh,
        target:reqPlatform,
        theme:reqTheme,
        orientation:reqOrient,
        sessionId:reqSession,
        prewarm:isFirstWeb
      })
    });
    const d=await r.json();
    if(!r.ok)showToast('Refresh failed: '+(d.error||r.status),{error:true});
    await loadState(activeVariantKey()===vk,false);
  }finally{
    S.inFlightKeys.delete(vk);
    renderBoard(false);
  }
}

function expectedCardCount(){
  const screens=S.state?.manifest?.screens||[];
  const isNative=S.platform==='ios'||S.platform==='ios-duo'||S.platform==='android';
  if(isNative)return screens.filter(s=>s.route==='/').length;
  return screens.length;
}

function renderAndEnsureSlice(refit=true){
  renderBoard(refit);
  if(S.state?.autoSync===false)return;
  const curTarget=activeTargetSpec();
  if(curTarget?.locked)return;
  const vk=activeVariantKey();
  const syncingKeys=S.state?.syncingKeys||[];
  const hasSliceWarn=Boolean(S.state?.warningsBySlice?.[vk]?.length);
  const cards=getActiveCards();
  const hasStale=cards.some(c=>c.variant?.stale);
  const needsSync=hasStale||cards.length<expectedCardCount();
  if(needsSync&&!hasSliceWarn&&!S.inFlightKeys.has(vk)&&!syncingKeys.includes(vk)&&(hasStale||!S.autoSyncAttempted.has(vk))){
    void syncActiveSlice(false);
  }
}

function stateSig(d){
  const frames=(d?.manifest?.screens||[]).map(s=>[
    s.id,
    s.route,
    (s.states||[]).map(st=>[
      st.id,
      Object.entries(st.variants||{}).map(([k,v])=>k+':'+(v.frameHash||'')+':'+(v.nodesFile||'')+':'+(v.stale?1:0))
    ])
  ]);
  const flows=(d?.flows||d?.manifest?.flows||[]).map(f=>[
    f.id,
    f.name,
    f.updatedAt,
    (f.steps||[]).map(st=>st.id+':'+(st.frameHash||''))
  ]);
  const sess=(d?.sessions||[]).map(s=>[s.id,s.label,s.hasSession,s.fingerprint,s.username,s.email]);
  const sb=d?.sandbox?[d.sandbox.mode,d.sandbox.connected,d.sandbox.wasConnected,d.sandbox.disconnectedReason,d.sandbox.signedIn,d.sandbox.credits,d.sandbox.balanceChecked,d.sandbox.connecting,d.sandbox.error,d.sandbox.pendingAuth?.status,d.sandbox.pendingAuth?.code]:null;
  return JSON.stringify([d?.devUrl,d?.manifest?.syncedAt,d?.watcher?.lastChangeAt,d?.watcher?.changeCount,d?.autoSync,d?.syncing,d?.syncingKeys,d?.loginInProgress,d?.lastSyncError,d?.warningsBySlice,sb,sess,frames,flows,(d?.comments||[]).map(c=>[c.id,c.status,c.body])]);
}

async function loadState(refit=false,autoSyncIfEmpty=true){
  const r=await fetch('/api/state');
  if(!r.ok)return;
  const data=await r.json();
  const prevSignedIn=Boolean(S.state?.sandbox?.signedIn);
  const next=stateSig(data);
  if(!refit&&next===S.sig)return;
  S.sig=next;
  S.state=data;
  const routeSig=(data?.manifest?.screens||[]).map(s=>s.route).join('|');
  if(routeSig!==S.lastScreenRouteSig){
    S.lastScreenRouteSig=routeSig;
    S.autoSyncAttempted.clear();
  }
  if(!prevSignedIn&&data.sandbox?.signedIn&&$('sandbox-backdrop').classList.contains('open')&&!data.sandbox?.connected&&!S.sandboxBusy){
    await refreshSandboxBalance(true);
    if(S.state?.sandbox?.credits===null||S.state?.sandbox?.credits>0){
      void handleSandboxAction();
    }
  }
  if(autoSyncIfEmpty)renderAndEnsureSlice(refit);
  else{
    renderBoard(refit);
    if(S.state?.autoSync!==false&&!activeTargetSpec()?.locked){
      const vk=activeVariantKey();
      const syncingKeys=S.state?.syncingKeys||[];
      const hasSliceWarn=Boolean(S.state?.warningsBySlice?.[vk]?.length);
      const cards=getActiveCards();
      const hasStale=cards.some(c=>c.variant?.stale);
      const hasMissing=cards.length<expectedCardCount();
      if((hasStale||hasMissing)&&!hasSliceWarn&&!S.inFlightKeys.has(vk)&&!syncingKeys.includes(vk)&&(hasStale||!S.autoSyncAttempted.has(vk))){
        void syncActiveSlice(false);
      }
    }
  }
}

async function saveComment(){
  if(S.savingComment||!S.pendingPin)return;
  const body=$('composer-text').value.trim();
  if(!body){$('composer-err').textContent='Please enter a comment.';$('composer-err').style.display='block';return;}
  S.savingComment=true;$('composer-save').disabled=true;
  try{
    const r=await fetch('/api/comments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...S.pendingPin,body})});
    const d=await r.json();
    if(!r.ok){$('composer-err').textContent=d.error||'Failed to save';$('composer-err').style.display='block';return;}
    S.state.comments=d.comments;S.sig=stateSig(S.state);
    S.drawerTab='open';
    closeComposer();renderBoard(false);$('drawer').classList.add('open');
  }finally{S.savingComment=false;$('composer-save').disabled=false;}
}

async function copyPrompt(triggerBtn){
  const isDock=triggerBtn===$('dock-copy-btn');
  const labelEl=isDock?$('dock-copy-label'):$('copy-prompt-btn');
  const prevText=labelEl.textContent;
  try{
    const r=await fetch('/api/comments/prompt');
    if(!r.ok)throw new Error();
    const d=await r.json();
    await navigator.clipboard.writeText(d.prompt||'');
    if(isDock)triggerBtn.dataset.copied='1';
    labelEl.textContent='Copied ✓';
  }catch{labelEl.textContent='Failed';}
  setTimeout(()=>{
    if(isDock)delete triggerBtn.dataset.copied;
    if(isDock)renderCommentsDrawer();
    else labelEl.textContent=prevText;
  },1400);
}

$('app-brand').onclick=async(e)=>{
  if(S.state?.devUrl)return;
  e.preventDefault();
  try{
    const r=await fetch('/api/dev-server/ensure',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const d=await r.json();
    if(r.ok&&d.devUrl){
      if(S.state)S.state.devUrl=d.devUrl;
      renderControls();
      window.open(d.devUrl,'_blank','noopener');
    }
  }catch{}
};
$('theme-seg').onclick=e=>{
  const b=e.target.closest('button[data-theme]');
  if(!b||S.theme===b.dataset.theme)return;
  S.theme=b.dataset.theme;
  renderAndEnsureSlice(false);
};
$('orient-seg').onclick=e=>{
  const b=e.target.closest('button[data-orient]');
  if(!b||b.disabled||activeOrientation()===b.dataset.orient)return;
  S.orientationByPlatform[S.platform]=b.dataset.orient;
  renderAndEnsureSlice(true);
};
$('expand-btn').onclick=()=>{S.expandAll=!S.expandAll;renderBoard(false);};
$('auth-seg').querySelector('button[data-auth="signed-out"]').onclick=()=>{
  if(S.sessionId==='signed-out')return;
  exitAllLiveModes({catchUp:false});
  S.sessionId='signed-out';
  closeUserMenu();
  renderAndEnsureSlice(false);
};
$('auth-seg').querySelector('button[data-auth="signed-in"]').onclick=()=>{
  const targetId=S.lastSignedInId||'signed-in';
  if(S.sessionId===targetId)return;
  exitAllLiveModes({catchUp:false});
  S.sessionId=targetId;
  closeUserMenu();
  renderAndEnsureSlice(false);
};
$('user-more-btn').onclick=e=>{
  e.stopPropagation();
  const m=$('user-menu');
  const open=!m.classList.contains('open');
  if(open){renderUserControls();m.classList.add('open');$('user-more-btn').setAttribute('aria-expanded','true');}
  else closeUserMenu();
};
$('um-add-toggle').onclick=()=>{
  $('um-add-toggle').style.display='none';
  $('um-form').classList.add('open');
  $('um-name').value='';
  $('um-err').style.display='none';
  $('um-name').focus();
};
$('um-cancel').onclick=()=>{
  $('um-form').classList.remove('open');
  $('um-add-toggle').style.display='';
  $('um-err').style.display='none';
};
function submitNewUser(){
  const rawName=$('um-name').value.trim();
  if(!rawName){
    $('um-err').textContent='Enter a role or user name (e.g. Admin, Editor).';
    $('um-err').style.display='block';
    return;
  }
  const id=rawName.toLowerCase().replace(/[^a-z0-9._-]+/g,'-').replace(/^[._-]+|[._-]+$/g,'')||'user';
  if(id==='signed-out'){
    $('um-err').textContent='Choose a role or user name other than signed-out.';
    $('um-err').style.display='block';
    return;
  }
  void startBrowserLogin({id,label:rawName,role:rawName,autoCreate:true});
}
$('um-auto-btn').onclick=()=>submitNewUser();

$('sandbox-pill').onclick=()=>{
  const sb=S.state?.sandbox||{};
  const outOfCredits=Boolean(sb.wasConnected&&!sb.connected&&((typeof sb.credits==='number'&&sb.credits<=0)||sb.disconnectedReason==='credits'));
  if(outOfCredits)window.open(sb.billingUrl||'https://www.disposabl.dev/pricing','_blank','noopener');
  openSandboxModal(null);
};
$('sb-close').onclick=closeSandboxModal;
$('sb-cancel').onclick=closeSandboxModal;
$('sb-action').onclick=()=>void handleSandboxAction();
$('sb-refresh-bal').onclick=()=>void refreshSandboxBalance(true);
$('sb-disconnect').onclick=()=>void disconnectSandbox();
$('sandbox-backdrop').onclick=e=>{if(e.target===$('sandbox-backdrop'))closeSandboxModal();};

document.addEventListener('click',e=>{
  if(!e.target.closest('.auth-wrap'))closeUserMenu();
  if(S.pendingPin&&!e.target.closest('#composer')&&!e.target.closest('.content-stage'))closeComposer();
});
$('flows-btn').onclick=()=>{S.viewMode=S.viewMode==='flows'?'screens':'flows';renderBoard(true);};
$('sync-btn').onclick=e=>{
  for(const k of S.liveCards.keys())applyLiveUpdate(k);
  void syncActiveSlice(e.shiftKey);
};
$('empty-sync-btn').onclick=()=>syncActiveSlice(false);
$('pan-tool-btn').onclick=()=>setCommentMode(false);
$('comment-btn').onclick=()=>setCommentMode(!S.commentMode);
$('dock-copy-btn').onclick=e=>copyPrompt(e.currentTarget);
$('drawer-btn').onclick=()=>{$('drawer').classList.toggle('open');};
$('drawer-close').onclick=()=>{$('drawer').classList.remove('open');};
$('tab-open').onclick=()=>{S.drawerTab='open';renderCommentsDrawer();};
$('tab-resolved').onclick=()=>{S.drawerTab='resolved';renderCommentsDrawer();};
$('copy-prompt-btn').onclick=e=>copyPrompt(e.currentTarget);
$('fit-btn').onclick=fitAll;
$('zoom-in').onclick=()=>zoomAt(1.25,innerWidth/2,innerHeight/2);
$('zoom-out').onclick=()=>zoomAt(0.8,innerWidth/2,innerHeight/2);
$('composer-cancel').onclick=closeComposer;
$('composer-save').onclick=saveComment;
$('composer-text').onkeydown=e=>{
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeComposer();return;}
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.stopPropagation();void saveComment();}
};

vp.onmousedown=e=>{
  const isMiddle=e.button===1;
  if(!isMiddle){
    if(S.commentMode&&e.target.closest('.content-stage'))return;
    if(e.target.closest('button,a,input,textarea,select,.pin,.hotspot,.artboard-hdr,.live-stage'))return;
    const sc=e.target.closest('.screen-scroll');
    if(sc&&e.offsetX>=sc.clientWidth)return;
  }
  e.preventDefault();
  S.pan=true;S.px=e.clientX;S.py=e.clientY;S.ox=S.tx;S.oy=S.ty;vp.classList.add('panning');
};
addEventListener('mousemove',e=>{if(S.pan){S.tx=S.ox+e.clientX-S.px;S.ty=S.oy+e.clientY-S.py;applyXf();}});
addEventListener('mouseup',()=>{S.pan=false;vp.classList.remove('panning');});
vp.addEventListener('wheel',e=>{
  e.preventDefault();
  if(e.ctrlKey||e.metaKey)zoomAt(Math.exp(-e.deltaY*0.008),e.clientX,e.clientY);
  else{S.tx-=e.deltaX;S.ty-=e.deltaY;applyXf();}
},{passive:false});

addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    if(S.pendingPin){e.preventDefault();closeComposer();return;}
    if(S.editingCommentId){e.preventDefault();S.editingCommentId=null;renderCommentsDrawer();return;}
    if(S.liveCards.size){e.preventDefault();exitAllLiveModes({catchUp:true});return;}
    closeUserMenu();closeSandboxModal();setCommentMode(false);
    return;
  }
  const tag=document.activeElement?.tagName;
  if(tag==='TEXTAREA'||tag==='INPUT'||tag==='SELECT')return;
  if(!e.metaKey&&!e.ctrlKey&&!e.altKey&&(e.key==='c'||e.key==='C')){setCommentMode(!S.commentMode);}
  if(!e.metaKey&&!e.ctrlKey&&!e.altKey&&(e.key==='v'||e.key==='V')){setCommentMode(false);}
});

/* Agent-parity browser bridge: everything a user can do, an AI agent browsing Canvas can do too */
window.__disposablCanvas={
  getState:()=>S.state,
  getComments:({openOnly=false}={})=>{
    const all=S.state?.comments||[];
    return openOnly?all.filter(c=>c.status!=='resolved'):all;
  },
  getPrompt:async()=>{
    const r=await fetch('/api/comments/prompt');
    return r.ok?(await r.json()).prompt:'';
  },
  addComment:async({route='/',body,selector=null,label=null,target=S.platform,theme=S.theme,orientation=activeOrientation(),sessionId=S.sessionId,stateId='default',author='agent',xPct=0.5,yPx=200})=>{
    const screen=(S.state?.manifest?.screens||[]).find(s=>s.route===route)||(S.state?.manifest?.screens||[])[0];
    const vk=target+':'+theme+':'+orientation+(sessionId&&sessionId!=='signed-out'?'@'+sessionId:'');
    const stObj=screen?.states?.find(st=>st.id===stateId)||screen?.states?.[0];
    const v=stObj?.variants?.[vk];
    const r=await fetch('/api/comments',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        screenId:screen?.id||'home',stateId,variantKey:vk,target,theme,orientation,sessionId,
        sessionLabel:(activeSessions().find(s=>s.id===sessionId)?.label||'Signed out'),
        route,sourceFile:screen?.sourceFile||null,xPct,yPx,
        contentWidth:v?.contentWidth||1440,contentHeight:v?.contentHeight||900,
        element:(selector||label)?{selector,label,role:null}:null,
        author,body
      })
    });
    const d=await r.json();
    if(r.ok&&S.state){S.state.comments=d.comments;S.sig=stateSig(S.state);renderBoard(false);}
    return d;
  },
  editComment:async(id,body)=>{
    const r=await fetch('/api/comments/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})});
    const d=await r.json();
    if(r.ok&&S.state){S.state.comments=d.comments;S.sig=stateSig(S.state);renderBoard(false);}
    return d;
  },
  resolveComment:async(id,resolutionNote=null)=>{
    const r=await fetch('/api/comments/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'resolved',...(resolutionNote?{resolutionNote}:{})})});
    const d=await r.json();
    if(r.ok&&S.state){S.state.comments=d.comments;S.sig=stateSig(S.state);renderBoard(false);}
    return d;
  },
  reopenComment:async(id)=>{
    const r=await fetch('/api/comments/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'open'})});
    const d=await r.json();
    if(r.ok&&S.state){S.state.comments=d.comments;S.sig=stateSig(S.state);renderBoard(false);}
    return d;
  },
  deleteComment:async(id)=>{
    const r=await fetch('/api/comments/'+encodeURIComponent(id),{method:'DELETE'});
    const d=await r.json();
    if(r.ok&&S.state){S.state.comments=d.comments;S.sig=stateSig(S.state);renderBoard(false);}
    return d;
  },
  refresh:(fresh=false)=>syncActiveSlice(Boolean(fresh)),
  setView:({platform,theme,orientation,sessionId,expandAll,viewMode,commentMode}={})=>{
    if(platform)S.platform=platform;
    if(theme)S.theme=theme;
    if(orientation&&S.platform!=='web-desktop')S.orientationByPlatform[S.platform]=orientation;
    if(sessionId)S.sessionId=sessionId;
    if(typeof expandAll==='boolean')S.expandAll=expandAll;
    if(viewMode)S.viewMode=viewMode;
    if(typeof commentMode==='boolean')setCommentMode(commentMode);
    renderAndEnsureSlice(true);
  }
};

addEventListener('beforeunload',()=>{
  if(S.liveCards.size){
    fetch('/api/interactive',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"clear"}',keepalive:true}).catch(()=>{});
  }
});

loadState(true,true);
setInterval(()=>{if(!document.hidden&&!$('composer').classList.contains('open'))loadState(false,false).catch(()=>{});},2000);
</script>
</body>
</html>`;
}
