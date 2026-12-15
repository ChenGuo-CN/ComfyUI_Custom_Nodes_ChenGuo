import { app } from "../../scripts/app.js";

function imageURL(value) {
    const match = value.match(/^(.*) \[(input|output|temp)\]$/);
    const path = (match?.[1] || value).replaceAll("\\", "/");
    const slash = path.lastIndexOf("/");
    const query = new URLSearchParams({
        filename: path.slice(slash + 1),
        subfolder: slash < 0 ? "" : path.slice(0, slash),
        type: match?.[2] || "input",
        rand: Date.now().toString(),
    });
    return app.api.apiURL(`/view?${query}`);
}

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("图像预览加载失败。"));
        image.src = url;
    });
}

async function refreshPreview(node) {
    const token = node.maskPreviewToken = (node.maskPreviewToken || 0) + 1;
    const imageName = node.widgets.find((widget) => widget.name === "image")?.value;
    const maskName = node.widgets.find((widget) => widget.name === "mask_image")?.value;
    if (!imageName) return;
    try {
        const image = await loadImage(imageURL(imageName));
        if (token !== node.maskPreviewToken) return;
        let preview = image;
        let previewURL;
        if (maskName && maskName !== "无") {
            const mask = await loadImage(imageURL(maskName));
            if (token !== node.maskPreviewToken) return;
            if (image.naturalWidth * mask.naturalHeight !== mask.naturalWidth * image.naturalHeight) {
                throw new Error("遮罩与图像画幅比例不匹配，加载失败。");
            }
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            context.drawImage(image, 0, 0);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const maskCanvas = document.createElement("canvas");
            maskCanvas.width = canvas.width;
            maskCanvas.height = canvas.height;
            const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
            maskContext.imageSmoothingEnabled = false;
            maskContext.drawImage(mask, 0, 0, canvas.width, canvas.height);
            const maskPixels = maskContext.getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 0; i < maskPixels.length; i += 4) {
                const gray = 0.299 * maskPixels[i] + 0.587 * maskPixels[i + 1] + 0.114 * maskPixels[i + 2];
                if (gray < 128) continue;
                pixels.data[i] = Math.round(pixels.data[i] * 0.45 + 255 * 0.55);
                pixels.data[i + 1] = Math.round(pixels.data[i + 1] * 0.45);
                pixels.data[i + 2] = Math.round(pixels.data[i + 2] * 0.45);
                pixels.data[i + 3] = 255;
            }
            context.putImageData(pixels, 0, 0);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
            if (!blob) throw new Error("无法生成遮罩预览。");
            previewURL = URL.createObjectURL(blob);
            preview = await loadImage(previewURL);
        }
        if (token !== node.maskPreviewToken) {
            if (previewURL) URL.revokeObjectURL(previewURL);
            return;
        }
        if (node.maskPreviewURL) URL.revokeObjectURL(node.maskPreviewURL);
        node.maskPreviewURL = previewURL;
        node.imgs = [preview];
        node.imageIndex = 0;
        node.setDirtyCanvas(true, true);
    } catch (error) {
        if (token === node.maskPreviewToken) alert(`遮罩预览失败：${error.message}`);
    }
}

app.registerExtension({
    name: "ChenGuo.LoadImageWithMask",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "ChenGuoLoadImageWithMask") return;

        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function() {
            const result = created?.apply(this, arguments);
            const image = this.widgets.find((widget) => widget.name === "image");
            const mask = this.widgets.find((widget) => widget.name === "mask_image");
            const imageUpload = this.widgets.find((widget) => widget.name === "upload");
            if (imageUpload) imageUpload.label = "上传图像";

            const imageCallback = image.callback;
            image.callback = (...args) => {
                const result = imageCallback?.apply(image, args);
                if (!this.maskPreviewReady) return result;
                mask.value = "无";
                refreshPreview(this);
                return result;
            };
            const maskCallback = mask.callback;
            mask.callback = (...args) => {
                const result = maskCallback?.apply(mask, args);
                refreshPreview(this);
                return result;
            };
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
                        if (!mask.options.values.includes(name)) mask.options.values.push(name);
                        mask.value = name;
                        mask.callback?.(name);
                        this.graph?.change();
                    } catch (error) {
                        alert(`遮罩上传失败：${error.message}`);
                    }
                };
                picker.click();
            }, { serialize: false });
            setTimeout(() => {
                this.maskPreviewReady = true;
                refreshPreview(this);
            }, 0);
            return result;
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function() {
            this.maskPreviewReady = false;
            const result = configured?.apply(this, arguments);
            setTimeout(() => {
                this.maskPreviewReady = true;
                refreshPreview(this);
            }, 0);
            return result;
        };
        const removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function() {
            if (this.maskPreviewURL) URL.revokeObjectURL(this.maskPreviewURL);
            return removed?.apply(this, arguments);
        };
    },
});
