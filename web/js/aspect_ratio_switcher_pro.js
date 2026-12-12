// 比例切换器（原 Pro）—— 前端联动逻辑
// 设计定稿见桌面《融合节点模拟.html》（决策 1~10）
// 2026-10-06 调整：移除「真实宽/真实高」行内标签与输出口，节点只输出 Latent。
// 显示层：标准控件在当前前端为 Vue 管理的 DOM，禁用后 combo/number 的值会被隐藏，
// 因此用「独立浮层」补绘灰行原值（不受 Vue 重渲染影响）；旧画布渲染前端自动回退前景绘制。
import { app } from "../../../scripts/app.js";

console.log("[geniusewzq] v1.4.6 loaded: AspectRatioSwitcherPro");

// ---------- 浮层样式（一次注入） ----------
(function injectStyle() {
    if (document.getElementById("gswq-pro-style")) return;
    const style = document.createElement("style");
    style.id = "gswq-pro-style";
    style.textContent = `
        /* 灰行补值：暗灰但可见（对齐模拟页"灰行仍显示原值"） */
        .gswq-ovdim {
            position: fixed; font-family: 'Segoe UI', sans-serif;
            color: rgba(236,236,236,.45); white-space: nowrap;
            pointer-events: none; z-index: 9989;
        }
        /* 底部只读行：真实输出分辨率 */
        .gswq-readout {
            display: flex; align-items: center; justify-content: space-between;
            gap: 8px; box-sizing: border-box; height: 26px; padding: 0 10px;
            font: 12px/26px 'Segoe UI', 'Microsoft YaHei', sans-serif;
            color: rgba(236,236,236,.92); white-space: nowrap; overflow: hidden;
            border-top: 1px solid rgba(255,255,255,.10);
            user-select: none; cursor: default;
        }
        .gswq-readout .gswq-readout-label { color: rgba(236,236,236,.55); flex: 0 0 auto; }
        .gswq-readout .gswq-readout-value {
            flex: 1 1 auto; text-align: right; overflow: hidden;
            text-overflow: ellipsis; font-variant-numeric: tabular-nums;
            color: rgba(236,236,236,.96);
        }
    `;
    document.head.appendChild(style);
})();

// ---------- 画布回退：旧画布渲染前端的灰行补值 ----------
function drawDimmedValueCanvas(ctx, node, y, h, text, rightEdge) {
    ctx.save();
    ctx.font = "12px 'Segoe UI', sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(236,236,236,.45)";
    ctx.fillText(text, node.size[0] - rightEdge, y + h / 2 + 0.5);
    ctx.restore();
}

// ---------- 浮层管理 ----------
function ensureOverlay(node) {
    if (node._gswqOv && node._gswqOv.isConnected) return node._gswqOv;
    const ov = document.createElement("div");
    ov.style.cssText = "position:fixed;left:0;top:0;pointer-events:none;";
    document.body.appendChild(ov);
    node._gswqOv = ov;
    return ov;
}

function ensureDimEl(ov, widget) {
    let el = widget._gswqOvDim;
    if (!el || !el.isConnected) {
        el = document.createElement("div");
        el.className = "gswq-ovdim";
        ov.appendChild(el);
        widget._gswqOvDim = el;
    }
    return el;
}

// 右对齐放进控件行（避开右侧箭头按钮区），字号随行高/缩放同步
function placeInRow(el, rect, rightOffset, baseFont) {
    const scale = Math.max(0.5, Math.min(2, rect.height / 26));
    el.style.fontSize = baseFont * scale + "px";
    el.style.visibility = "visible";
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = rect.right - rightOffset * scale - w + "px";
    el.style.top = rect.top + rect.height / 2 - h / 2 + "px";
}

// ---------- 计算口径（与后端 aspect_ratio_switcher_pro.py 完全一致） ----------
const RATIOS = {
    "1:1 方形": [1, 1],
    "2:3 竖版照片": [2, 3],
    "3:2 横版照片": [3, 2],
    "3:4 竖版标准": [3, 4],
    "4:3 标准": [4, 3],
    "9:16 竖屏": [9, 16],
    "16:9 宽屏": [16, 9],
    "21:9 超宽": [21, 9],
};
const MAX_SIDE = 16384;
const roundTo = (v, m) => Math.max(m, Math.min(MAX_SIDE, Math.round(v / m) * m));

// ---------- 记住最后一次操作（跨启动 / 跨工作流保留） ----------
// 只记「用户会反复调的那几项」；Latent来源 由连线状态自动决定，不记。
const LAST_KEY = "geniusewzq.arsp.last.v1";
const PERSIST_FIELDS = ["尺寸模式", "宽高比", "百万像素", "倍数", "自定义宽度", "自定义高度", "输出方向"];

function loadLastUsed() {
    try {
        const raw = localStorage.getItem(LAST_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        return data && typeof data === "object" ? data : null;
    } catch (e) {
        return null; // 隐私模式 / 脏数据：按未记住处理
    }
}

function saveLastUsed(widgets) {
    try {
        const out = {};
        for (const name of PERSIST_FIELDS) {
            const w = widgets[name];
            if (w) out[name] = w.value;
        }
        localStorage.setItem(LAST_KEY, JSON.stringify(out));
    } catch (e) { /* 写入失败不影响使用 */ }
}

// 把记住的值安全套回控件：越界夹紧、失效选项忽略、类型不符忽略
function applyLastUsed(widgets, saved) {
    if (!saved) return;
    const bool = (w, v) => (typeof v === "boolean" ? v : undefined);
    const combo = (w, v) => {
        const list = w.options?.values;
        if (Array.isArray(list) && list.length && !list.includes(v)) return undefined;
        return typeof v === "string" ? v : undefined;
    };
    const num = (w, v) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return undefined;
        const min = Number.isFinite(w.options?.min) ? w.options.min : -Infinity;
        const max = Number.isFinite(w.options?.max) ? w.options.max : Infinity;
        const out = Math.min(max, Math.max(min, n));
        const p = Number.isInteger(w.options?.precision) ? w.options.precision : null;
        return p === null ? out : Number(out.toFixed(p));
    };
    const rules = {
        "尺寸模式": bool,
        "宽高比": combo,
        "百万像素": num,
        "倍数": num,
        "自定义宽度": num,
        "自定义高度": num,
        "输出方向": bool,
    };
    for (const [name, coerce] of Object.entries(rules)) {
        const w = widgets[name];
        if (!w || saved[name] === undefined) continue;
        const v = coerce(w, saved[name]);
        if (v !== undefined) w.value = v;
    }
}

// 需要在置灰时补绘原值的控件（开关型原生保留文字，不用补）
const DIM_FORMATTERS = {
    "宽高比": (w) => String(w.value),
    "百万像素": (w) => Number(w.value).toFixed(1),
    "倍数": (w) => String(w.value),
    "自定义宽度": (w) => String(w.value),
    "自定义高度": (w) => String(w.value),
};

// 控件说明（模拟页说明卡 ①②③ → 悬停提示）
const TOOLTIPS = {
    "Latent来源": "未连输入时锁定为「节点自建空白Latent」；连入 Latent 后自动开启透传，仍可手动切回自建（手动选择会被记住，切换工作流不会改回去）",
    "尺寸模式": "关＝百万像素比例；开＝手动自定义（自定义宽高生效）",
    "宽高比": "目标画幅比例，共 8 种",
    "百万像素": "① 画面总像素量（0.1~16 MP），决定清晰度总量",
    "倍数": "② 宽高取整步长，必须 ≥8；越大对齐越粗、比例偏差可能变大，推荐 32",
    "自定义宽度": "③ 手动模式下生效，自动就近取整到「倍数」",
    "自定义高度": "③ 手动模式下生效，自动就近取整到「倍数」",
    "输出方向": "开＝对调宽高（透传时会真实转置画面）",
};

app.registerExtension({
    name: "Geniusewzq.AspectRatioSwitcherPro",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AspectRatioSwitcherPro") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const created = onNodeCreated?.apply(this, arguments);
            const node = this;

            const byName = {};
            (node.widgets || []).forEach((w) => (byName[w.name] = w));
            node._gswqW = byName;
            if (!byName["Latent来源"]) return created; // 后端未加载时静默保护

            Object.entries(TOOLTIPS).forEach(([name, tip]) => {
                if (byName[name]) byName[name].tooltip = tip;
            });

            // 决策 9 初始态：未连线 → 锁定为自建
            byName["Latent来源"].disabled = true;
            byName["Latent来源"].value = false;

            // ---- 记住最后一次操作：新节点沿用上次的选择 ----
            // 载入工作流时 configure() 随后会用工作流里的值覆盖，因此只影响「新建」的节点
            applyLastUsed(byName, loadLastUsed());
            node._gswqRestoring = true; // 还原期间不回写，避免把旧工作流的旧值当成「最后一次操作」
            setTimeout(() => { node._gswqRestoring = false; }, 400);

            // 画布坐标记录（回退路径用）
            (node.widgets || []).forEach((w) => {
                if (w._gswqWrapped || typeof w.draw !== "function") return;
                w._gswqWrapped = true;
                const origDraw = w.draw;
                w.draw = function (ctx, n, width, y, height) {
                    w._gswqY = y;
                    w._gswqH = height;
                    return origDraw.apply(this, arguments);
                };
            });

            // ---- 置灰联动（原生 disabled：禁交互 + 原生灰显；值由浮层/画布补绘） ----
            node._gswqApplyLocks = () => {
                const pass = byName["Latent来源"].value === true;
                const manual = byName["尺寸模式"].value === true;
                byName["尺寸模式"].disabled = pass;
                byName["宽高比"].disabled = pass || manual;
                byName["百万像素"].disabled = pass || manual;
                byName["倍数"].disabled = pass;
                byName["自定义宽度"].disabled = pass || !manual;
                byName["自定义高度"].disabled = pass || !manual;
            };

            // ---- 连线状态自愈（决策 9 补强）----
            // Node 2.0（Vue 节点）里 onConnectionsChange 并不总能触发；一旦漏触发，
            // 开关会一直停在「节点自建空白Latent」且置灰拨不动。这里不依赖任何事件，
            // 每帧直接读输入端口的连线状态并同步开关值/可交互状态。
            node._gswqHadLink = false;
            node._gswqManualOff = false;
            node._gswqLastValue = undefined;
            const latentLinkId = () => {
                const input = (node.inputs || []).find((i) => String(i && i.type).toUpperCase() === "LATENT");
                return input ? input.link : null;
            };
            const linkAlive = (id) => {
                const links = node.graph && node.graph.links;
                if (id == null || !links) return id != null;
                if (typeof links.has === "function") return links.has(id);
                return !!links[id];
            };
            node._gswqSyncLinkState = () => {
                const w = byName["Latent来源"];
                if (!w) return;
                const id = latentLinkId();
                const hasLink = id != null && linkAlive(id);
                if (!hasLink) {
                    node._gswqHadLink = false;
                    node._gswqManualOff = false;
                    if (w.disabled !== true) w.disabled = true;
                    if (w.value !== false) {
                        w.value = false;
                        node._gswqApplyLocks();
                        node._gswqUpdate();
                    }
                    node._gswqLastValue = false;
                    return;
                }
                if (w.disabled !== false) w.disabled = false;
                if (node._gswqRestoring || node._gswqLoading) {
                    // 工作流还原中：只解锁，不判「用户手动拨动」
                    node._gswqHadLink = true;
                    node._gswqLastValue = w.value;
                    return;
                }
                if (!node._gswqHadLink) {
                    // 断开→连上的瞬间：默认切到透传（用户手动关过的除外）
                    node._gswqHadLink = true;
                    if (!node._gswqManualOff) w.value = true;
                    node._gswqLastValue = w.value;
                    node._gswqApplyLocks();
                    node._gswqUpdate();
                    return;
                }
                // 已连线：值不等于上一帧我们写入的值 → 说明是用户手动拨的
                if (node._gswqLastValue !== undefined && w.value !== node._gswqLastValue) {
                    node._gswqManualOff = w.value === false;
                }
                const target = node._gswqManualOff ? false : true;
                if (w.value !== target) w.value = target;
                node._gswqLastValue = w.value;
            };

            // ---- 计算（与后端同口径，仅用于百万像素模式回填显示） ----
            const calc = (manual) => {
                const mult = Math.max(8, Number(byName["倍数"].value) || 32);
                if (manual) {
                    return [
                        roundTo(Number(byName["自定义宽度"].value) || 1024, mult),
                        roundTo(Number(byName["自定义高度"].value) || 1024, mult),
                    ];
                }
                const [rw, rh] = RATIOS[byName["宽高比"].value] || [16, 9];
                const mp = Math.min(16, Math.max(0.1, Number(byName["百万像素"].value) || 1));
                const scale = Math.sqrt((mp * 1048576) / (rw * rh));
                return [roundTo(rw * scale, mult), roundTo(rh * scale, mult)];
            };

            let backfilling = false;
            // 只有「用户真的动了控件」才写回记忆值
            const persist = () => {
                if (node._gswqRestoring) return;
                saveLastUsed(byName);
            };
            node._gswqPersist = persist;
            // 延迟一拍再写回：控件常常「先回调、后赋值」，等一拍才读得到新值；顺带合并拖动时的连续改动
            let persistTimer = null;
            const persistSoon = () => {
                if (persistTimer) clearTimeout(persistTimer);
                persistTimer = setTimeout(() => {
                    persistTimer = null;
                    persist();
                }, 120);
            };
            // 兜底监听：不依赖各控件回调的实现细节，值一变就在下一帧写回
            const snapKey = () => PERSIST_FIELDS.map((n) => String(byName[n]?.value)).join("|");
            let lastSnap = snapKey();
            node._gswqResetSnap = () => { lastSnap = snapKey(); };
            node._gswqWatchChanges = () => {
                if (node._gswqRestoring) return;
                const key = snapKey();
                if (key === lastSnap) return;
                lastSnap = key;
                persist();
            };
            node._gswqUpdate = () => {
                if (backfilling) return;
                const pass = byName["Latent来源"].value === true;
                const manual = byName["尺寸模式"].value === true;
                if (!pass && !manual) {
                    // 百万像素模式：算好的真实尺寸回填进自定义宽高（灰行补绘即显示该值）
                    const [w, h] = calc(false);
                    const swapped = byName["输出方向"].value === true;
                    backfilling = true;
                    try {
                        byName["自定义宽度"].value = swapped ? h : w;
                        byName["自定义高度"].value = swapped ? w : h;
                    } finally { backfilling = false; }
                }
                node._gswqSyncOverlay?.();
                node._gswqSyncReadout?.();
            };

            // ---- 控件联动回调 ----
            const hook = (name, extra) => {
                const widget = byName[name];
                if (!widget) return;
                const old = widget.callback;
                widget.callback = (v) => {
                    if (extra) extra(v);
                    node._gswqApplyLocks();
                    node._gswqUpdate();
                    persistSoon();
                    return old ? old.call(widget, v) : undefined;
                };
            };
            // 切到手动模式的瞬间：自定义宽高自动继承刚才百万像素模式算出的尺寸（模拟页行为）
            hook("尺寸模式", (v) => {
                if (v === true) {
                    const [w, h] = calc(false);
                    backfilling = true;
                    try {
                        byName["自定义宽度"].value = w;
                        byName["自定义高度"].value = h;
                    } finally { backfilling = false; }
                }
            });
            ["Latent来源", "宽高比", "百万像素", "倍数", "输出方向"].forEach((n) => hook(n));
            ["自定义宽度", "自定义高度"].forEach((n) => {
                const widget = byName[n];
                if (!widget) return;
                const old = widget.callback;
                widget.callback = (v) => {
                    node._gswqUpdate();
                    persistSoon();
                    return old ? old.call(widget, v) : undefined;
                };
            });

            // ---- 浮层同步：每帧把灰行原值放到正确的屏幕位置 ----
            node._gswqSyncOverlay = () => {
                const collapsed = !!node.flags?.collapsed;
                const ov = ensureOverlay(node);
                let anyVisible = false;

                Object.entries(DIM_FORMATTERS).forEach(([name, fn]) => {
                    const w = byName[name];
                    if (!w) return;
                    const el = ensureDimEl(ov, w);
                    const rect = w.element?.isConnected ? w.element.getBoundingClientRect() : null;
                    if (collapsed || w.disabled !== true || !rect || rect.width < 10) {
                        el.style.visibility = "hidden";
                        return;
                    }
                    el.textContent = fn(w);
                    placeInRow(el, rect, 58, 12);
                    anyVisible = true;
                });

                ov.style.display = anyVisible ? "" : "none";

                // 自愈（决策 9）：未连线→锁定自建；有连线→解锁并默认透传
                node._gswqSyncLinkState?.();

                node._gswqWatchChanges?.();
            };

            // ---- 底部只读行：实时显示「真实输出的分辨率」 ----
            // 用 DOM widget 承载（serialize=false → 不写入 workflows 的 widgets_values）
            const readoutText = () => {
                const pass = byName["Latent来源"].value === true;
                const manual = byName["尺寸模式"].value === true;
                const swap = byName["输出方向"].value === true;
                // 输入槽 0 是「Latent来源」这个控件位，真正的 Latent 连线在最后一槽，按名字/类型找
                const latSlot = (node.inputs || []).find((i) => i && (
                    String(i.type || "").toUpperCase() === "LATENT" ||
                    String(i.name || "").toLowerCase() === "latent"
                ));
                const hasLink = !!(latSlot && latSlot.link != null);
                if (pass && hasLink) return swap ? "跟随输入 Latent · 已对调" : "跟随输入 Latent";
                let [w, h] = manual ? calc(true) : calc(false);
                if (swap) [w, h] = [h, w];
                const mp = (w * h) / 1048576;
                return `${w} × ${h}  ·  ${mp.toFixed(2)} MP`;
            };

            let readoutValueEl = null;
            node._gswqSyncReadout = () => {
                if (!readoutValueEl) return;
                const text = readoutText();
                if (readoutValueEl.textContent !== text) readoutValueEl.textContent = text;
            };

            if (typeof node.addDOMWidget === "function") {
                const row = document.createElement("div");
                row.className = "gswq-readout";
                const label = document.createElement("span");
                label.className = "gswq-readout-label";
                label.textContent = "真实分辨率";
                const value = document.createElement("span");
                value.className = "gswq-readout-value";
                row.append(label, value);
                readoutValueEl = value;

                const rw = node.addDOMWidget("真实分辨率", "gswq_readout", row, {
                    serialize: false,
                    hideOnZoom: false,
                    margin: 4, // 默认 margin=10 会把 26px 的行压成 6px，文字溢出节点
                    getValue: () => readoutText(),
                    setValue: () => {},
                });
                rw.serialize = false;
                rw.serializeValue = () => undefined;
                rw.computeLayoutSize = () => ({ minHeight: 26, maxHeight: 26, minWidth: 0 });
                node._gswqReadoutEl = row;
            }

            node._gswqReadoutText = readoutText;

            // Nodes 2.0（Vue 节点）：节点不再走 canvas 前景绘制，
            // 灰行补值浮层和底部只读行原本靠 onDrawForeground 每帧同步，
            // 新版前端里这个回调根本不触发 → 用 rAF 自己驱动一份（旧画布下不做事）。
            if (node._gswqRaf == null) {
                const tick = () => {
                    if (node._gswqRaf == null) return;
                    node._gswqSyncLinkState?.();
                    const vueMode = !!(window.LiteGraph && window.LiteGraph.vueNodesMode);
                    if (vueMode) {
                        if (node.flags?.collapsed) {
                            if (node._gswqOv) node._gswqOv.style.display = "none";
                        } else {
                            node._gswqSyncOverlay?.();
                        }
                        node._gswqSyncReadout?.();
                    }
                    node._gswqRaf = requestAnimationFrame(tick);
                };
                node._gswqRaf = requestAnimationFrame(tick);
            }
            node._gswqApplyLocks();
            node._gswqUpdate();
            node._gswqSyncReadout();
            return created;
        };

        // ---- 每帧同步浮层；旧画布前端走前景绘制回退 ----
        const onDrawForeground = nodeType.prototype.onDrawForeground;
        nodeType.prototype.onDrawForeground = function (ctx) {
            onDrawForeground?.apply(this, arguments);
            const byName = this._gswqW;
            if (!byName || this.flags?.collapsed) return;

            const domMode = !!byName["自定义宽度"]?.element?.isConnected
                || !!this._gswqReadoutEl?.isConnected;
            if (domMode) {
                this._gswqSyncOverlay?.();
                this._gswqSyncReadout?.();
                return;
            }

            Object.entries(DIM_FORMATTERS).forEach(([name, fn]) => {
                const w = byName[name];
                if (!w || w.disabled !== true || w._gswqY == null) return;
                drawDimmedValueCanvas(ctx, this, w._gswqY, w._gswqH, fn(w), 56);
            });

            // 旧画布前端没有 DOM widget：直接在节点底部画一行
            const text = this._gswqReadoutText?.();
            if (text) {
                ctx.save();
                ctx.font = "12px 'Segoe UI', sans-serif";
                ctx.textBaseline = "middle";
                ctx.textAlign = "left";
                ctx.fillStyle = "rgba(236,236,236,.55)";
                ctx.fillText("真实分辨率", 12, this.size[1] - 11);
                ctx.textAlign = "right";
                ctx.fillStyle = "rgba(236,236,236,.9)";
                ctx.fillText(text, this.size[0] - 12, this.size[1] - 11);
                ctx.restore();
            }
        };

        // ---- 决策 9：Latent 输入连入→自动开启透传；断开→锁定回自建 ----
        // 重要（用户反馈）：加载工作流时连线会被重放，此时绝不能覆盖用户保存的开关值，
        // 否则「连了线 + 手动选自建」的节点一切换工作流就被改回「使用输入Latent」。
        const onConnectionsChange = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (side, slot, connect, linkInfo, ioSlot) {
            onConnectionsChange?.apply(this, arguments);
            const input = this.inputs?.[slot];
            if (side !== 1 || !input || input.type !== "LATENT") return;
            const byName = this._gswqW;
            if (!byName || !byName["Latent来源"]) return;
            const hasLink = connect === true || input.link != null;
            if (!hasLink) {
                // 断开：已不可能透传，强制回到自建
                byName["Latent来源"].value = false;
                byName["Latent来源"].disabled = true;
            } else if (this._gswqLoading) {
                // 工作流还原中的连线重放：只解锁控件，保留保存的选择
                byName["Latent来源"].disabled = false;
            } else {
                // 用户手动连线：默认切到透传（之后仍可手动关掉，且开关值会被工作流记住）
                byName["Latent来源"].value = true;
                byName["Latent来源"].disabled = false;
            }
            this._gswqSyncLinkState?.();
            this._gswqApplyLocks?.();
            this._gswqUpdate?.();
        };

        // ---- 加载校正（决策 9）：只修正「不可能」的组合，其余保留工作流里的选择 ----
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function (info) {
            this._gswqLoading = true;
            onConfigure?.apply(this, arguments);
            const byName = this._gswqW;
            if (!byName || !byName["Latent来源"]) return;
            const src = byName["Latent来源"];
            // 还原时连线可能还没重放，也可能没有 type 字段 —— 名字/类型任一命中即认作 Latent 连线
            const isLatentSlot = (i) => i && i.link != null &&
                (String(i.name || "").toLowerCase() === "latent" || String(i.type || "").toUpperCase() === "LATENT");
            const savedLatentLink = ((info && info.inputs) || []).some(isLatentSlot);
            const liveLatentLink = (this.inputs || []).some(isLatentSlot);
            const hasLink = savedLatentLink || liveLatentLink;
            if (!hasLink) {
                // 没连线就只能自建
                src.value = false;
                src.disabled = true;
            } else {
                // 有连线：保留工作流里保存的值（旧工作流没这一项 → 按自动透传处理）
                src.value = src.value === undefined || src.value === null ? true : src.value === true;
                src.disabled = false;
            }
            // 还原窗口内（连线重放期间）不做 drift 判定；结束后按最终落盘值重建基线
            const self = this;
            this._gswqRestoring = true;
            this._gswqHadLink = hasLink;
            this._gswqManualOff = false;
            this._gswqLastValue = src.value;
            setTimeout(() => {
                const w = self._gswqW?.["Latent来源"];
                self._gswqRestoring = false;
                if (!w) return;
                self._gswqHadLink = hasLink;
                self._gswqManualOff = hasLink && w.value === false;
                self._gswqLastValue = w.value;
            }, 320);
            this._gswqApplyLocks?.();
            this._gswqUpdate?.();
            this._gswqResetSnap?.();     // 以工作流里的值为基线，避免把旧值写回记忆
            setTimeout(() => { this._gswqLoading = false; }, 0);
        };

        // ---- 节点删除时清理浮层 ----
        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            onRemoved?.apply(this, arguments);
            if (this._gswqRaf != null) cancelAnimationFrame(this._gswqRaf);
            this._gswqRaf = null;
            this._gswqOv?.remove();
            this._gswqOv = null;
        };
    },
});



