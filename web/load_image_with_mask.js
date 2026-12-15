import { app } from "../../scripts/app.js";

app.registerExtension({
    name: "ChenGuo.LoadImageWithMask",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "ChenGuoLoadImageWithMask") return;

        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function() {
            const result = created?.apply(this, arguments);
            const imageUpload = this.widgets?.find((widget) => widget.name === "upload");
            if (imageUpload) imageUpload.label = "上传图像";
            this.addWidget("button", "上传遮罩", null, () => {
                const picker = document.createElement("input");
                picker.type = "file";
                picker.accept = "image/*";
                picker.onchange = async () => {
                    const file = picker.files?.[0];
                    if (!file) return;
                    const form = new FormData();
                    form.append("image", file);
                    form.append("type", "input");
                    try {
                        const response = await app.api.fetchApi("/upload/image", { method: "POST", body: form });
                        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
                        const uploaded = await response.json();
                        const name = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
                        const mask = this.widgets.find((widget) => widget.name === "mask_image");
                        if (!mask.options.values.includes(name)) mask.options.values.push(name);
                        mask.value = name;
                        mask.callback?.(name);
                        this.graph?.change();
                        this.setDirtyCanvas(true, true);
                    } catch (error) {
                        alert(`遮罩上传失败：${error.message}`);
                    }
                };
                picker.click();
            }, { serialize: false });
            this.setSize([this.size[0], Math.max(this.size[1], this.computeSize()[1])]);
            return result;
        };
    },
});
