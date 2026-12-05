import { app } from "../../scripts/app.js";

const NODE_NAME = "ChenGuoPresetPrompt";

function widget(node, name) {
    return node.widgets?.find((item) => item.name === name);
}

function read(node, name) {
    try {
        return JSON.parse(widget(node, name)?.value || "[]");
    } catch {
        return [];
    }
}

function write(node, name, value) {
    widget(node, name).value = JSON.stringify(value);
    refreshPreview(node);
    node.graph?.change();
    node.setDirtyCanvas(true, true);
}

function promptPreview(node) {
    const prompts = new Map(read(node, "presets").map((entry) => [entry.name, entry.prompt]));
    const prefix = widget(node, "prefix")?.value || "";
    const suffix = widget(node, "suffix")?.value || "";
    const parts = read(node, "selected_names")
        .filter((name) => prompts.has(name))
        .map((name) => `${prefix}${prompts.get(name)}${suffix}`);
    let result = "";
    for (const part of parts) {
        if (result) result += result.trimEnd().endsWith(",") ? " " : ", ";
        result += part;
    }
    if (result && !result.trimEnd().endsWith(",")) result += ",";
    return result;
}

function refreshPreview(node) {
    if (node.promptPreview) node.promptPreview.value = promptPreview(node);
}

function openEditor(node) {
    const overlay = document.createElement("div");
    Object.assign(overlay.style, {
        position: "fixed", inset: "0", zIndex: "10000", background: "#0009",
        display: "flex", alignItems: "center", justifyContent: "center",
    });
    const panel = document.createElement("div");
    Object.assign(panel.style, {
        background: "#272727", color: "#eee", padding: "20px", borderRadius: "8px",
        width: "min(680px, 90vw)", maxHeight: "85vh", overflow: "auto", font: "14px sans-serif",
    });
    overlay.append(panel);
    document.body.append(overlay);

    const heading = document.createElement("h3");
    heading.textContent = "预设提示词";
    panel.append(heading);
    const list = document.createElement("div");
    panel.append(list);
    const previewLabel = document.createElement("div");
    previewLabel.textContent = "最终提示词预览";
    previewLabel.style.marginTop = "12px";
    const preview = document.createElement("textarea");
    preview.readOnly = true;
    Object.assign(preview.style, {
        width: "100%", height: "110px", boxSizing: "border-box", margin: "6px 0 12px",
    });
    panel.append(previewLabel, preview);
    const add = document.createElement("button");
    add.textContent = "添加预设";
    const close = document.createElement("button");
    close.textContent = "完成";
    close.style.marginLeft = "10px";
    close.onclick = () => overlay.remove();
    panel.append(add, close);
    overlay.onclick = (event) => {
        if (event.target === overlay) overlay.remove();
    };

    function edit(index = -1) {
        const entries = read(node, "presets");
        const old = entries[index];
        list.replaceChildren();
        const name = document.createElement("input");
        name.placeholder = "名称";
        name.value = old?.name || "";
        Object.assign(name.style, { width: "100%", boxSizing: "border-box", marginBottom: "8px" });
        const prompt = document.createElement("textarea");
        prompt.placeholder = "提示词";
        prompt.value = old?.prompt || "";
        Object.assign(prompt.style, { width: "100%", height: "180px", boxSizing: "border-box" });
        const save = document.createElement("button");
        save.textContent = "保存";
        save.onclick = () => {
            const label = name.value.trim();
            if (!label || !prompt.value.trim()) return alert("请填写名称和提示词。");
            if (entries.some((entry, i) => i !== index && entry.name === label)) return alert("名称已存在。");
            if (index < 0) entries.push({ name: label, prompt: prompt.value });
            else entries[index] = { name: label, prompt: prompt.value };
            write(node, "presets", entries);
            if (old && old.name !== label) {
                write(node, "selected_names", read(node, "selected_names").map((value) => value === old.name ? label : value));
            }
            render();
        };
        const cancel = document.createElement("button");
        cancel.textContent = "取消";
        cancel.style.marginLeft = "10px";
        cancel.onclick = render;
        list.append(name, prompt, save, cancel);
    }

    function render() {
        list.replaceChildren();
        const entries = read(node, "presets");
        const selected = read(node, "selected_names");
        for (const [index, entry] of entries.entries()) {
            const row = document.createElement("div");
            Object.assign(row.style, { display: "flex", alignItems: "center", gap: "8px", padding: "5px 0" });
            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = selected.includes(entry.name);
            check.onchange = () => {
                const names = read(node, "selected_names");
                write(node, "selected_names", check.checked ? [...names, entry.name] : names.filter((name) => name !== entry.name));
                preview.value = promptPreview(node);
            };
            const label = document.createElement("span");
            label.textContent = entry.name;
            label.title = entry.prompt;
            label.style.flex = "1";
            const change = document.createElement("button");
            change.textContent = "编辑";
            change.onclick = () => edit(index);
            const remove = document.createElement("button");
            remove.textContent = "删除";
            remove.onclick = () => {
                entries.splice(index, 1);
                write(node, "presets", entries);
                write(node, "selected_names", read(node, "selected_names").filter((name) => name !== entry.name));
                render();
            };
            row.append(check, label, change, remove);
            list.append(row);
        }
        preview.value = promptPreview(node);
    }

    add.onclick = () => edit();
    render();
}

app.registerExtension({
    name: "ChenGuo.PresetPrompt",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_NAME) return;
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function() {
            const result = created?.apply(this, arguments);
            for (const name of ["presets", "selected_names"]) {
                const item = widget(this, name);
                if (item) item.hidden = true;
            }
            this.addWidget("button", "选择 / 管理预设", null, () => openEditor(this), { serialize: false });
            const preview = document.createElement("textarea");
            preview.readOnly = true;
            preview.placeholder = "选择预设后在这里预览最终提示词";
            Object.assign(preview.style, {
                width: "100%", height: "150px", boxSizing: "border-box", resize: "none",
            });
            this.promptPreview = preview;
            this.addDOMWidget("提示词预览", "textarea", preview, {
                serialize: false, getMinHeight: () => 150, getMaxHeight: () => 150,
            });
            const node = this;
            for (const name of ["prefix", "suffix"]) {
                const item = widget(this, name);
                const callback = item?.callback;
                if (item) item.callback = function(...args) {
                    const value = callback?.apply(this, args);
                    refreshPreview(node);
                    return value;
                };
            }
            refreshPreview(this);
            this.setSize([Math.max(this.size[0], 380), Math.max(this.computeSize()[1], 260)]);
            return result;
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function() {
            const result = configured?.apply(this, arguments);
            refreshPreview(this);
            setTimeout(() => refreshPreview(this), 0);
            this.setSize([Math.max(this.size[0], 380), Math.max(this.computeSize()[1], 260)]);
            return result;
        };
    },
});
