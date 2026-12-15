import { app } from "../../scripts/app.js";

function imageRef(value) {
    const match = value.match(/^(.*) \[(input|output|temp)\]$/);
    const path = (match?.[1] || value).replaceAll("\\", "/");
    const slash = path.lastIndexOf("/");
    return {
        filename: path.slice(slash + 1),
        subfolder: slash < 0 ? "" : path.slice(0, slash),
        type: match?.[2] || "input",
    };
}

function imageRoute(value, channel) {
    const query = new URLSearchParams({ ...imageRef(value), rand: Date.now().toString() });
    if (channel) query.set("channel", channel);
    return `/view?${query}`;
}

function imageURL(value) {
    return app.api.apiURL(imageRoute(value));
}

function loadImage(value) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`无法读取 ${value}`));
        image.src = imageURL(value);
    });
}

function canvasBlob(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法编码遮罩图层。")), "image/png");
    });
}

async function uploadLayer(blob, filename, route, originalRef) {
    const form = new FormData();
    form.append("image", blob, filename);
    form.append("type", "input");
    if (originalRef) form.append("original_ref", JSON.stringify(originalRef));
    const response = await app.api.fetchApi(route, { method: "POST", body: form });
    if (!response.ok) throw new Error(`${filename} 上传失败：${response.status} ${response.statusText}`);
    return response.json();
}

async function importMask(node) {
    const imageWidget = node.widgets.find((widget) => widget.name === "image");
    const maskWidget = node.widgets.find((widget) => widget.name === "mask_image");
    const sourceName = imageWidget.value;
    const maskName = maskWidget.value;
    if (!sourceName || !maskName || maskName === "无") return;
    const key = `${sourceName}\n${maskName}`;
    if (node.maskImportingKey === key) return;
    node.maskImportingKey = key;
    const token = node.maskImportToken = (node.maskImportToken || 0) + 1;
    try {
        const [source, mask] = await Promise.all([loadImage(sourceName), loadImage(maskName)]);
        if (token !== node.maskImportToken) return;
        if (source.naturalWidth * mask.naturalHeight !== mask.naturalWidth * source.naturalHeight) {
            throw new Error("遮罩与图像画幅比例不匹配，加载失败。");
        }

        const width = source.naturalWidth;
        const height = source.naturalHeight;
        const sourceCanvas = document.createElement("canvas");
        sourceCanvas.width = width;
        sourceCanvas.height = height;
        const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });
        sourceContext.drawImage(source, 0, 0);
        const sourcePixels = sourceContext.getImageData(0, 0, width, height).data;

        const maskCanvas = document.createElement("canvas");
        maskCanvas.width = width;
        maskCanvas.height = height;
        const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
        maskContext.imageSmoothingEnabled = false;
        maskContext.drawImage(mask, 0, 0, width, height);
        const maskPixels = maskContext.getImageData(0, 0, width, height);
        for (let i = 0; i < maskPixels.data.length; i += 4) {
            const gray = 0.299 * maskPixels.data[i] + 0.587 * maskPixels.data[i + 1] + 0.114 * maskPixels.data[i + 2];
            maskPixels.data[i] = 0;
            maskPixels.data[i + 1] = 0;
            maskPixels.data[i + 2] = 0;
            maskPixels.data[i + 3] = Math.min(sourcePixels[i + 3], gray >= 128 ? 0 : 255);
        }
        maskContext.putImageData(maskPixels, 0, 0);
        const blankCanvas = document.createElement("canvas");
        blankCanvas.width = width;
        blankCanvas.height = height;
        const [alphaBlob, blankBlob] = await Promise.all([canvasBlob(maskCanvas), canvasBlob(blankCanvas)]);
        if (token !== node.maskImportToken) return;

        const stamp = `${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;
        const originalRef = imageRef(sourceName);
        const rgbResponse = await app.api.fetchApi(imageRoute(sourceName, "rgb"));
        if (!rgbResponse.ok) throw new Error("无法读取原图颜色图层。");
        const rgbBlob = await rgbResponse.blob();
        if (token !== node.maskImportToken) return;
        await uploadLayer(alphaBlob, `clipspace-mask-${stamp}.png`, "/upload/mask", originalRef);
        await uploadLayer(blankBlob, `clipspace-paint-${stamp}.png`, "/upload/image");
        await uploadLayer(rgbBlob, `clipspace-painted-${stamp}.png`, "/upload/image");
        const uploaded = await uploadLayer(alphaBlob, `clipspace-painted-masked-${stamp}.png`, "/upload/mask", originalRef);
        if (token !== node.maskImportToken) return;

        const name = `${uploaded.name} [input]`;
        const preview = await loadImage(name);
        if (token !== node.maskImportToken) return;
        if (!imageWidget.options.values.includes(name)) imageWidget.options.values.push(name);
        maskWidget.value = "无";
        node.applyingMask = true;
        try {
            imageWidget.value = name;
            imageWidget.callback?.(name);
        } finally {
            node.applyingMask = false;
        }
        node.properties.image = name;
        node.imgs = [preview];
        node.imageIndex = 0;
        node.graph?.change();
        node.setDirtyCanvas(true, true);
    } catch (error) {
        if (token === node.maskImportToken) alert(`遮罩加载失败：${error.message}`);
    } finally {
        if (node.maskImportingKey === key) node.maskImportingKey = null;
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
                if (this.maskImportReady && !this.applyingMask) {
                    this.maskImportToken = (this.maskImportToken || 0) + 1;
                    mask.value = "无";
                }
                return result;
            };
            const maskCallback = mask.callback;
            mask.callback = (...args) => {
                const result = maskCallback?.apply(mask, args);
                if (this.maskImportReady) importMask(this);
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
                    } catch (error) {
                        alert(`遮罩上传失败：${error.message}`);
                    }
                };
                picker.click();
            }, { serialize: false });
            setTimeout(() => {
                this.maskImportReady = true;
                if (mask.value !== "无") importMask(this);
            }, 0);
            return result;
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function() {
            this.maskImportReady = false;
            const result = configured?.apply(this, arguments);
            setTimeout(() => {
                this.maskImportReady = true;
                const mask = this.widgets.find((widget) => widget.name === "mask_image");
                if (mask.value !== "无") importMask(this);
            }, 0);
            return result;
        };
    },
});
