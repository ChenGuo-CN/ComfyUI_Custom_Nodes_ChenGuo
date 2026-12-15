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

function loadImage(value) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`无法读取 ${value}`));
        image.src = imageURL(value);
    });
}

function isCombinedImage(value) {
    return /(?:^|[\\/])chenguo-mask-[^\\/]+\.png(?: \[input\])?$/.test(value);
}

function isPaintedImage(value) {
    return /(?:^|[\\/])clipspace-painted-masked-[^\\/]+\.png(?: \[input\])?$/.test(value);
}

async function applyMask(node) {
    const imageWidget = node.widgets.find((widget) => widget.name === "image");
    const maskWidget = node.widgets.find((widget) => widget.name === "mask_image");
    const sourceWidget = node.widgets.find((widget) => widget.name === "source_image");
    const maskName = maskWidget?.value;
    if (!imageWidget || !maskName || maskName === "无") return;
    if (isCombinedImage(imageWidget.value) && !node.maskChanged) return;
    const sourceName = sourceWidget.value || imageWidget.value;
    const token = node.maskToken = (node.maskToken || 0) + 1;
    node.isUploading = true;
    node.setDirtyCanvas(true, true);
    try {
        const [image, mask] = await Promise.all([loadImage(sourceName), loadImage(maskName)]);
        if (token !== node.maskToken) return;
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
            pixels.data[i + 3] = gray >= 128 ? 0 : 255;
        }
        context.putImageData(pixels, 0, 0);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("无法生成带遮罩的图像。");
        if (token !== node.maskToken) return;
        const form = new FormData();
        form.append("image", blob, `chenguo-mask-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
        form.append("type", "input");
        const response = await app.api.fetchApi("/upload/image", { method: "POST", body: form });
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const uploaded = await response.json();
        if (token !== node.maskToken) return;
        const name = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name} [input]` : uploaded.name;
        if (!imageWidget.options.values.includes(name)) imageWidget.options.values.push(name);
        sourceWidget.value = sourceName;
        node.maskChanged = false;
        node.applyingMask = true;
        imageWidget.value = name;
        imageWidget.callback?.(name);
        node.applyingMask = false;
        node.imgs = [await loadImage(name)];
        node.imageIndex = 0;
        node.graph?.change();
        node.setDirtyCanvas(true, true);
    } catch (error) {
        if (token === node.maskToken) alert(`遮罩加载失败：${error.message}`);
    } finally {
        if (token === node.maskToken) {
            node.isUploading = false;
            node.setDirtyCanvas(true, true);
        }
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
            const source = this.widgets.find((widget) => widget.name === "source_image");
            source.hidden = true;
            const imageUpload = this.widgets.find((widget) => widget.name === "upload");
            if (imageUpload) imageUpload.label = "上传图像";

            const imageCallback = image.callback;
            image.callback = (...args) => {
                const result = imageCallback?.apply(image, args);
                if (this.applyingMask) return result;
                if (isPaintedImage(image.value)) {
                    mask.value = "无";
                } else if (!isCombinedImage(image.value) && mask.value !== "无") {
                    source.value = image.value;
                    applyMask(this);
                } else if (mask.value === "无") {
                    source.value = "";
                }
                return result;
            };
            const maskCallback = mask.callback;
            mask.callback = (...args) => {
                const result = maskCallback?.apply(mask, args);
                this.maskChanged = true;
                if (mask.value === "无") {
                    this.maskToken = (this.maskToken || 0) + 1;
                    if ((isCombinedImage(image.value) || isPaintedImage(image.value)) && source.value) {
                        image.value = source.value;
                        image.callback?.(image.value);
                    }
                    source.value = "";
                } else {
                    applyMask(this);
                }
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
            return result;
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function() {
            const result = configured?.apply(this, arguments);
            setTimeout(() => {
                const source = this.widgets.find((widget) => widget.name === "source_image");
                if (!source.value && this.properties.maskSourceImage) source.value = this.properties.maskSourceImage;
                delete this.properties.maskSourceImage;
                applyMask(this);
            }, 0);
            return result;
        };
    },
});
