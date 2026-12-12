import { app } from "../../../scripts/app.js";

console.log("[geniusewzq] v1.4.0 loaded: DynamicPromptChain（提示词链接器）");

// 端口整理规则（v1.4.0）：
//  1) 先清「悬空端口」——input.link 指向的连线在 graph.links 里已经不存在（撤销/重做、
//     工作流快照回放都会留下这种残渣）。这是「撤销到 1 组、输出还是原来多组」的根因：
//     界面看着断了，序列化出去的 prompt 里还挂着旧连线的来源。
//  2) 只从「尾部」删多余的未连接口，不再重命名端口（重命名会让保存后的旧连线对错位置）。
//  3) 末尾始终留一个空口；clip 保持最上。
//  4) 每帧节流自愈 + onConfigure（撤销/重做/加载）后立刻自愈，不依赖 onConnectionsChange。

const isInputPort = (p) => !!p && typeof p.name === "string" && p.name.startsWith("input_");

const getLinkById = (graph, id) => {
    if (!graph || id === null || id === undefined) return null;
    const links = graph.links;
    if (!links) return null;
    if (typeof links.get === "function") return links.get(id) || null;
    return links[id] || null;
};

const inputIndex = (p) => {
    const n = parseInt(String(p.name).slice(6), 10);
    return Number.isFinite(n) ? n : 0;
};

const normalizePorts = function (reason) {
    if (!this || !this.inputs) return false;
    if (this.flags && this.flags.collapsed) return false;

    const graph = this.graph || app.graph;
    let changed = false;

    // 1) 清悬空端口
    for (let i = 0; i < this.inputs.length; i++) {
        const inp = this.inputs[i];
        if (!isInputPort(inp)) continue;
        if (inp.link === null || inp.link === undefined) continue;
        if (!getLinkById(graph, inp.link)) {
            inp.link = null;
            changed = true;
        }
    }

    // 2) 尾部多余的未连接口只留一个（只从尾部删，绝不重排已连接端口的索引）
    const unconnectedInputs = () => this.inputs.filter((p) => isInputPort(p) && (p.link === null || p.link === undefined));
    let guard = 0;
    while (guard++ < 64) {
        const last = this.inputs[this.inputs.length - 1];
        if (!isInputPort(last)) break;
        if (last.link !== null && last.link !== undefined) break;
        if (unconnectedInputs().length <= 1) break;
        this.removeInput(this.inputs.length - 1);
        changed = true;
    }

    // 3) 末尾空口 / 至少一个 input_ 端口
    const tail = this.inputs[this.inputs.length - 1];
    const hasInputPort = this.inputs.some(isInputPort);
    if (!hasInputPort) {
        this.addInput("input_1", "STRING");
        changed = true;
    } else if (isInputPort(tail) && tail.link !== null && tail.link !== undefined) {
        const maxIndex = Math.max(0, ...this.inputs.filter(isInputPort).map(inputIndex));
        this.addInput("input_" + (maxIndex + 1), "STRING");
        changed = true;
    }

    // 4) clip 端口置顶（已经在上方时不动，避免无意义的重排）
    const clipIndex = this.inputs.findIndex((p) => p && p.name === "clip");
    const firstInputPortIndex = this.inputs.findIndex(isInputPort);
    if (clipIndex > 0 && firstInputPortIndex >= 0 && clipIndex > firstInputPortIndex) {
        const clipInput = this.inputs.splice(clipIndex, 1)[0];
        this.inputs.unshift(clipInput);
        changed = true;
    }

    if (changed) {
        try {
            const want = this.computeSize()[1];
            if (!this.size || Math.abs((this.size[1] || 0) - want) > 0.5) {
                this.setSize([this.size ? this.size[0] : 220, want]);
            }
        } catch (err) {
            /* 节点还没布局完，下一帧再来 */
        }
        if (this.setDirtyCanvas) this.setDirtyCanvas(true, true);
        if (reason) console.log("[geniusewzq] 端口已整理（" + reason + "）");
    }
    return changed;
};

app.registerExtension({
    name: "geniusewzq.DynamicPromptChain",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "DynamicPromptChain") return;

        // 连接/断开时立即整理
        const onConnectionsChange = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (type, index, connected) {
            if (onConnectionsChange) onConnectionsChange.apply(this, arguments);
            if (type !== 1) return; // 仅输入端
            // 断开事件里 this.inputs[index].link 可能已经是 null，也可能还挂着旧 id，两种都交给自愈
            normalizePorts.call(this, connected ? "连接" : "断开");
        };

        // 加载 / 撤销 / 重做 / 粘贴：都会走 onConfigure，这里补一次
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            if (onConfigure) onConfigure.apply(this, arguments);
            const self = this;
            requestAnimationFrame(() => normalizePorts.call(self, "加载或撤销"));
        };

        // 创建后首次整理（等端口恢复完）
        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            if (onNodeCreated) onNodeCreated.apply(this, arguments);
            const self = this;
            setTimeout(() => normalizePorts.call(self, "创建"), 100);
        };

        // 每帧节流自愈：兜住没有事件可挂的路径（快捷键撤销、快照回放、批量脚本改图）
        const onDrawForeground = nodeType.prototype.onDrawForeground;
        nodeType.prototype.onDrawForeground = function (ctx) {
            if (onDrawForeground) onDrawForeground.apply(this, arguments);
            const now = Date.now();
            if (!this._gswqLastFix || now - this._gswqLastFix > 200) {
                this._gswqLastFix = now;
                normalizePorts.call(this, "");
            }
        };
    },
});
