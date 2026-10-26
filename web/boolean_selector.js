import { app } from "../../scripts/app.js";

const NODE_NAME = "ChenGuoBooleanSelector";
const OPTION_LIMIT = 8;

function getWidget(node, name) {
    return node.widgets?.find((widget) => widget.name === name);
}

function setWidgetVisible(widget, visible) {
    if (!widget) {
        return;
    }
    widget.hidden = !visible;
}

function getConfiguredLabels(node) {
    const value = String(getWidget(node, "option_labels")?.value ?? "");
    const labels = value.split(/\r?\n/).map((label) => label.trim()).filter(Boolean);
    return labels.length ? labels.slice(0, OPTION_LIMIT) : ["选项 1"];
}

function getOptionLabels(node) {
    const labels = getConfiguredLabels(node);
    return Array.from({ length: OPTION_LIMIT }, (_, index) => labels[index] || `选项 ${index + 1}`);
}

function getOptionCount(node) {
    return getConfiguredLabels(node).length;
}

function normalizeSelection(node, selectedIndex = -1) {
    const enabled = Boolean(getWidget(node, "master_switch")?.value);
    const exclusive = getWidget(node, "selection_mode")?.value === "多选一";
    const count = getOptionCount(node);
    let keptSelection = false;

    for (let index = 0; index < OPTION_LIMIT; index++) {
        const widget = getWidget(node, `option_${index + 1}`);
        if (!widget) {
            continue;
        }
        widget.disabled = !enabled || index >= count;
        if (!enabled || index >= count) {
            widget.value = false;
        } else if (exclusive && widget.value) {
            if (selectedIndex >= 0) {
                widget.value = index === selectedIndex;
            } else if (keptSelection) {
                widget.value = false;
            } else {
                keptSelection = true;
            }
        }
    }
}

function setGroupEnabled(group, enabled) {
    group.recomputeInsideNodes?.();
    const groupNodes = group._children ? Array.from(group._children) : (group.nodes ?? []);
    const stack = [...groupNodes];
    const mode = enabled ? LiteGraph.ALWAYS : 4;

    while (stack.length) {
        const child = stack.pop();
        child.mode = mode;
        if (child.isSubgraphNode?.() && child.subgraph?.nodes) {
            stack.push(...child.subgraph.nodes);
        }
    }

    group.rgthree_hasAnyActiveNode = enabled;
    group.graph?.setDirtyCanvas(true, false);
}

function syncGroups(node) {
    const groups = node.graph?._groups ?? [];
    const labels = getOptionLabels(node);
    const count = getOptionCount(node);
    const masterEnabled = Boolean(getWidget(node, "master_switch")?.value);

    for (let index = 0; index < OPTION_LIMIT; index++) {
        const enabled = masterEnabled && index < count && Boolean(getWidget(node, `option_${index + 1}`)?.value);
        for (const group of groups) {
            if (group.title?.trim() === labels[index]) {
                setGroupEnabled(group, enabled);
            }
        }
    }
}

function syncOutputs(node, labels, count) {
    while (node.outputs.length > count) {
        const index = node.outputs.length - 1;
        node.removeOutput(index);
    }
    while (node.outputs.length < count) {
        node.addOutput(labels[node.outputs.length], "BOOLEAN");
    }
    for (let index = 0; index < count; index++) {
        node.outputs[index].name = labels[index];
        node.outputs[index].label = labels[index];
        node.outputs[index].type = "BOOLEAN";
    }
}

function refreshNode(node) {
    const count = getOptionCount(node);
    const labels = getOptionLabels(node);
    const optionCountWidget = getWidget(node, "option_count");

    if (optionCountWidget) {
        optionCountWidget.value = count;
        optionCountWidget.hidden = true;
    }

    for (let index = 0; index < OPTION_LIMIT; index++) {
        const widget = getWidget(node, `option_${index + 1}`);
        if (widget) {
            widget.label = labels[index];
            setWidgetVisible(widget, index < count);
        }
    }

    normalizeSelection(node);
    syncGroups(node);
    syncOutputs(node, labels, count);
    const size = node.computeSize();
    node.setSize([Math.max(node.size[0], 300), Math.max(size[1], 160)]);
    node.setDirtyCanvas(true, true);
}

function chainCallback(widget, callback) {
    const original = widget?.callback;
    if (!widget) {
        return;
    }
    widget.callback = function(value, ...args) {
        const result = original?.apply(this, [value, ...args]);
        callback(value);
        return result;
    };
}

app.registerExtension({
    name: "ChenGuo.BooleanSelector",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_NAME) {
            return;
        }

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function() {
            const result = onNodeCreated?.apply(this, arguments);

            chainCallback(getWidget(this, "master_switch"), () => refreshNode(this));
            chainCallback(getWidget(this, "selection_mode"), () => {
                normalizeSelection(this);
                syncGroups(this);
                this.setDirtyCanvas(true, true);
            });
            chainCallback(getWidget(this, "option_count"), () => refreshNode(this));
            chainCallback(getWidget(this, "option_labels"), () => refreshNode(this));

            for (let index = 0; index < OPTION_LIMIT; index++) {
                chainCallback(getWidget(this, `option_${index + 1}`), (value) => {
                    normalizeSelection(this, value ? index : -1);
                    syncGroups(this);
                    this.setDirtyCanvas(true, true);
                });
            }

            refreshNode(this);
            return result;
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function() {
            const result = onConfigure?.apply(this, arguments);
            refreshNode(this);
            setTimeout(() => refreshNode(this), 0);
            return result;
        };
    },
});
