import math

import numpy as np
import scipy.ndimage
import torch
import torch.nn.functional as F
from .preset_prompt import ChenGuoPresetPrompt
from .load_image_with_mask import ChenGuoLoadImageWithMask


def _resize(image, height, width):
    height = int(height)
    width = int(width)
    if height <= 0 or width <= 0:
        return image.new_zeros((image.shape[0], max(height, 0), max(width, 0), image.shape[-1]))
    if image.shape[1] == height and image.shape[2] == width:
        return image
    x = image.permute(0, 3, 1, 2)
    x = F.interpolate(x, size=(height, width), mode="bicubic", align_corners=False)
    return x.permute(0, 2, 3, 1).clamp(0, 1)


def _pad_edge(center, left, right, top, bottom):
    if left == right == top == bottom == 0:
        return center
    _, h, w, _ = center.shape
    device = center.device
    idx_h = torch.arange(-top, h + bottom, device=device).clamp(0, h - 1).long()
    idx_w = torch.arange(-left, w + right, device=device).clamp(0, w - 1).long()
    return center.index_select(1, idx_h).index_select(2, idx_w)


def _pad_repeat(center, left, right, top, bottom):
    if left == right == top == bottom == 0:
        return center
    _, h, w, _ = center.shape
    device = center.device
    idx_h = torch.remainder(torch.arange(-top, h + bottom, device=device), h).long()
    idx_w = torch.remainder(torch.arange(-left, w + right, device=device), w).long()
    return center.index_select(1, idx_h).index_select(2, idx_w)


def _pad_reflect(center, left, right, top, bottom):
    if left == right == top == bottom == 0:
        return center
    x = center.permute(0, 3, 1, 2)
    remaining = [int(left), int(right), int(top), int(bottom)]
    while any(v > 0 for v in remaining):
        _, _, cur_h, cur_w = x.shape
        pl = min(remaining[0], max(cur_w - 1, 0)) if cur_w > 1 else 0
        pr = min(remaining[1], max(cur_w - 1, 0)) if cur_w > 1 else 0
        pt = min(remaining[2], max(cur_h - 1, 0)) if cur_h > 1 else 0
        pb = min(remaining[3], max(cur_h - 1, 0)) if cur_h > 1 else 0
        if pl == pr == pt == pb == 0:
            x = F.pad(x, (remaining[0], remaining[1], remaining[2], remaining[3]), mode="replicate")
            break
        x = F.pad(x, (pl, pr, pt, pb), mode="reflect")
        remaining[0] -= pl
        remaining[1] -= pr
        remaining[2] -= pt
        remaining[3] -= pb
    return x.permute(0, 2, 3, 1).contiguous()


def _pad_solid(center, left, right, top, bottom, solid_rgb):
    _, h, w, _ = center.shape
    ch = h + top + bottom
    cw = w + left + right
    canvas = center.new_empty((1, ch, cw, 3))
    color = torch.tensor(solid_rgb, dtype=center.dtype, device=center.device).view(1, 1, 1, 3)
    canvas[:] = color
    canvas[:, top:top + h, left:left + w, :] = center
    return canvas


def _pad_image(center, left, right, top, bottom, mode, solid_rgb):
    if left == right == top == bottom == 0:
        return center
    if mode == "edge":
        return _pad_edge(center, left, right, top, bottom)
    if mode == "repeat":
        return _pad_repeat(center, left, right, top, bottom)
    if mode == "reflect":
        return _pad_reflect(center, left, right, top, bottom)
    return _pad_solid(center, left, right, top, bottom, solid_rgb)


def _compose_directional_canvas(center, left, right, top, bottom, lt_mode, rb_mode, lt_rgb, rb_rgb):
    _, h, w, _ = center.shape
    ch = h + top + bottom
    cw = w + left + right
    canvas = center.new_empty((1, ch, cw, 3))
    canvas[:, top:top + h, left:left + w, :] = center

    if left > 0:
        left_canvas = _pad_image(center, left, 0, 0, 0, lt_mode, lt_rgb)
        canvas[:, top:top + h, :left, :] = left_canvas[:, :, :left, :]
    if right > 0:
        right_canvas = _pad_image(center, 0, right, 0, 0, rb_mode, rb_rgb)
        canvas[:, top:top + h, left + w:, :] = right_canvas[:, :, w:, :]
    if top > 0:
        top_canvas = _pad_image(center, 0, 0, top, 0, lt_mode, lt_rgb)
        canvas[:, :top, left:left + w, :] = top_canvas[:, :top, :, :]
    if bottom > 0:
        bottom_canvas = _pad_image(center, 0, 0, 0, bottom, rb_mode, rb_rgb)
        canvas[:, top + h:, left:left + w, :] = bottom_canvas[:, h:, :, :]

    return canvas.contiguous()


def _rgb_triplet(r, g, b):
    return [r / 255.0, g / 255.0, b / 255.0]


class ChenGuoPrepareOutpaintCanvas:
    @classmethod
    def INPUT_TYPES(cls):
        modes = ["edge", "repeat", "reflect", "solid"]
        return {"required": {
            "image": ("IMAGE",),
            "target_megapixels": ("FLOAT", {"default": 1.5, "min": 0.1, "max": 16.0, "step": 0.1}),
            "aspect_width": ("INT", {"default": 9, "min": 1, "max": 100, "step": 1}),
            "aspect_height": ("INT", {"default": 16, "min": 1, "max": 100, "step": 1}),
            "left_top_fill": (modes,),
            "right_bottom_fill": (modes,),
            "left_top_r": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
            "left_top_g": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
            "left_top_b": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
            "right_bottom_r": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
            "right_bottom_g": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
            "right_bottom_b": ("INT", {"default": 128, "min": 0, "max": 255, "step": 1}),
        }}

    RETURN_TYPES = ("IMAGE", "MASK", "CHENGUO_OUTPAINT_META", "STRING")
    RETURN_NAMES = ("低分辨率扩图画布", "新增区域遮罩", "扩图几何信息", "尺寸说明")
    FUNCTION = "run"
    CATEGORY = "ChenGuo / 图像扩图与回拼"

    def run(
        self,
        image,
        target_megapixels,
        aspect_width,
        aspect_height,
        left_top_fill,
        right_bottom_fill,
        left_top_r,
        left_top_g,
        left_top_b,
        right_bottom_r,
        right_bottom_g,
        right_bottom_b,
    ):
        batch, h, w, channels = image.shape
        if batch != 1:
            raise ValueError("ChenGuo 扩图节点当前只支持单张图片(batch_size=1)。")
        if channels != 3:
            raise ValueError("ChenGuo 扩图节点要求 RGB 图像。")
        aw, ah = int(aspect_width), int(aspect_height)
        target_ratio = aw / ah
        source_ratio = w / h
        pixels = float(target_megapixels) * 1_000_000
        ideal_w = math.sqrt(pixels * target_ratio)
        ideal_h = math.sqrt(pixels / target_ratio)
        cw = max(32, int(ideal_w // 16) * 16)
        ch = max(32, int(ideal_h // 16) * 16)

        if abs(source_ratio - target_ratio) < 1e-9:
            ow, oh = cw, ch
            left = top = 0
        elif source_ratio < target_ratio:
            ow = max(16, min(cw - 16, int(round((ch * source_ratio) / 16) * 16)))
            oh = ch
            left = (cw - ow) // 2
            top = 0
        else:
            ow = cw
            oh = max(16, min(ch - 16, int(round((cw / source_ratio) / 16) * 16)))
            left = 0
            top = (ch - oh) // 2

        right = cw - ow - left
        bottom = ch - oh - top
        center = _resize(image, oh, ow)
        lt_rgb = _rgb_triplet(left_top_r, left_top_g, left_top_b)
        rb_rgb = _rgb_triplet(right_bottom_r, right_bottom_g, right_bottom_b)
        canvas = _compose_directional_canvas(center, left, right, top, bottom, left_top_fill, right_bottom_fill, lt_rgb, rb_rgb)

        mask = center.new_ones((1, ch, cw))
        mask[:, top:top + oh, left:left + ow] = 0
        meta = {
            "original_size": (int(w), int(h)),
            "low_canvas_size": (int(cw), int(ch)),
            "low_center_box": (int(left), int(top), int(ow), int(oh)),
            "aspect": (aw, ah),
            "orientation": "horizontal" if source_ratio < target_ratio else ("vertical" if source_ratio > target_ratio else "none"),
            "left_top_fill": left_top_fill,
            "right_bottom_fill": right_bottom_fill,
            "left_top_rgb_255": (int(left_top_r), int(left_top_g), int(left_top_b)),
            "right_bottom_rgb_255": (int(right_bottom_r), int(right_bottom_g), int(right_bottom_b)),
        }

        report = (
            f"原图 {w}x{h} | 低分辨率画布 {cw}x{ch} ({cw*ch/1e6:.2f} MP) | 中心 {ow}x{oh} | "
            f"填充 [左{left},右{right},上{top},下{bottom}] | 左/上={left_top_fill} | 右/下={right_bottom_fill}"
        )
        if left_top_fill == "solid":
            report += f" | 左/上 RGB({left_top_r},{left_top_g},{left_top_b})"
        if right_bottom_fill == "solid":
            report += f" | 右/下 RGB({right_bottom_r},{right_bottom_g},{right_bottom_b})"
        return (canvas, mask, meta, report)


class ChenGuoRestoreOutpaintSeamMask:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "original_image": ("IMAGE",),
                "outpainted_lowres": ("IMAGE",),
                "geometry": ("CHENGUO_OUTPAINT_META",),
                "seam_overlap_px": ("INT", {"default": 64, "min": 0, "max": 1024, "step": 1}),
            },
            "optional": {
                "blend_mode": (["hard", "soft"], {"default": "soft"}),
                "blend_width": ("INT", {"default": 24, "min": 0, "max": 1024, "step": 1}),
            },
        }

    RETURN_TYPES = ("IMAGE", "MASK", "MASK", "STRING")
    RETURN_NAMES = ("高清回拼图像", "新增区域及接缝遮罩", "回拼混合遮罩", "回拼说明")
    FUNCTION = "run"
    CATEGORY = "ChenGuo / 图像扩图与回拼"

    def run(self, original_image, outpainted_lowres, geometry, seam_overlap_px, blend_mode="soft", blend_width=24):
        b, h, w, c = original_image.shape
        if b != 1 or outpainted_lowres.shape[0] != 1:
            raise ValueError("ChenGuo 扩图节点当前只支持单张图片(batch_size=1)。")
        if (w, h) != tuple(geometry["original_size"]):
            raise ValueError("输入的高清原图与前一阶段的几何信息不一致。请连接同一个 LoadImage。")
        cw, ch = geometry["low_canvas_size"]
        if (outpainted_lowres.shape[2], outpainted_lowres.shape[1]) != (cw, ch):
            raise ValueError("扩图结果尺寸与低分辨率画布不一致。请勿在回拼前缩放 VAE 解码结果。")
        left_low, top_low, ow, oh = geometry["low_center_box"]
        aw, ah = geometry["aspect"]
        orientation = geometry["orientation"]
        overlap = min(max(0, int(seam_overlap_px)), max(w, h))
        device = original_image.device
        if outpainted_lowres.device != device or outpainted_lowres.dtype != original_image.dtype:
            outpainted_lowres = outpainted_lowres.to(device=device, dtype=original_image.dtype)
        if orientation == "horizontal":
            final_w = max(w, math.ceil(h * aw / ah))
            pad_l = (final_w - w) // 2
            pad_r = final_w - w - pad_l
            result = original_image.new_empty((1, h, final_w, 3))
            if pad_l:
                result[:, :, :pad_l] = _resize(outpainted_lowres[:, :, :left_low], h, pad_l)
            result[:, :, pad_l:pad_l + w] = original_image
            if pad_r:
                result[:, :, pad_l + w:] = _resize(outpainted_lowres[:, :, left_low + ow:], h, pad_r)
            blend = min(max(0, int(blend_width)), w // (2 if pad_l and pad_r else 1)) if blend_mode == "soft" else 0
            if blend:
                generated_center = _resize(outpainted_lowres[:, :, left_low:left_low + ow], h, w)
                alpha = torch.arange(1, blend + 1, device=device, dtype=original_image.dtype) / blend
                if pad_l:
                    result[:, :, pad_l:pad_l + blend] = torch.lerp(
                        generated_center[:, :, :blend], original_image[:, :, :blend], alpha.view(1, 1, blend, 1))
                if pad_r:
                    result[:, :, pad_l + w - blend:pad_l + w] = torch.lerp(
                        generated_center[:, :, w - blend:], original_image[:, :, w - blend:],
                        alpha.flip(0).view(1, 1, blend, 1))
            mask = original_image.new_zeros((1, h, final_w))
            if pad_l:
                mask[:, :, :min(final_w, pad_l + overlap)] = 1
            if pad_r:
                mask[:, :, max(0, pad_l + w - overlap):] = 1
            blend_mask = mask.clone()
            blend_mask[:, :, pad_l:pad_l + w] = 0
            ov = min(overlap, w)
            if ov:
                alpha = 1 - torch.arange(1, ov + 1, device=device, dtype=mask.dtype) / (ov + 1)
                if pad_l:
                    blend_mask[:, :, pad_l:pad_l + ov] = alpha.view(1, 1, ov)
                if pad_r:
                    blend_mask[:, :, pad_l + w - ov:pad_l + w] = torch.maximum(
                        blend_mask[:, :, pad_l + w - ov:pad_l + w],
                        alpha.flip(0).view(1, 1, ov))
            padding_report = f"左{pad_l}px / 右{pad_r}px"
        elif orientation == "vertical":
            final_h = max(h, math.ceil(w * ah / aw))
            pad_t = (final_h - h) // 2
            pad_b = final_h - h - pad_t
            result = original_image.new_empty((1, final_h, w, 3))
            if pad_t:
                result[:, :pad_t, :] = _resize(outpainted_lowres[:, :top_low, :], pad_t, w)
            result[:, pad_t:pad_t + h, :] = original_image
            if pad_b:
                result[:, pad_t + h:, :] = _resize(outpainted_lowres[:, top_low + oh:, :], pad_b, w)
            blend = min(max(0, int(blend_width)), h // (2 if pad_t and pad_b else 1)) if blend_mode == "soft" else 0
            if blend:
                generated_center = _resize(outpainted_lowres[:, top_low:top_low + oh, :], h, w)
                alpha = torch.arange(1, blend + 1, device=device, dtype=original_image.dtype) / blend
                if pad_t:
                    result[:, pad_t:pad_t + blend, :] = torch.lerp(
                        generated_center[:, :blend, :], original_image[:, :blend, :], alpha.view(1, blend, 1, 1))
                if pad_b:
                    result[:, pad_t + h - blend:pad_t + h, :] = torch.lerp(
                        generated_center[:, h - blend:, :], original_image[:, h - blend:, :],
                        alpha.flip(0).view(1, blend, 1, 1))
            mask = original_image.new_zeros((1, final_h, w))
            if pad_t:
                mask[:, :min(final_h, pad_t + overlap), :] = 1
            if pad_b:
                mask[:, max(0, pad_t + h - overlap):, :] = 1
            blend_mask = mask.clone()
            blend_mask[:, pad_t:pad_t + h, :] = 0
            ov = min(overlap, h)
            if ov:
                alpha = 1 - torch.arange(1, ov + 1, device=device, dtype=mask.dtype) / (ov + 1)
                if pad_t:
                    blend_mask[:, pad_t:pad_t + ov, :] = alpha.view(1, ov, 1)
                if pad_b:
                    blend_mask[:, pad_t + h - ov:pad_t + h, :] = torch.maximum(
                        blend_mask[:, pad_t + h - ov:pad_t + h, :],
                        alpha.flip(0).view(1, ov, 1))
            padding_report = f"上{pad_t}px / 下{pad_b}px"
        else:
            result = original_image.clone()
            mask = original_image.new_zeros((1, h, w))
            blend_mask = mask.clone()
            blend = 0
            padding_report = "原图符合目标比例，无需扩图"
        report = (
            f"最终尺寸 {result.shape[2]}x{result.shape[1]} | 扩展 {padding_report} | "
            f"回拼融合 {blend_mode} {blend}px | 后续接缝重绘向原图内覆盖 {overlap}px"
        )
        return (result, mask, blend_mask, report)


class ChenGuoMaskInnerFeather:
    """One-sided inward feather of a binary MASK, leaving the outside exactly zero."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "mask": ("MASK",),
            "blend_width": ("INT", {"default": 64, "min": 0, "max": 2048, "step": 1}),
            "blend_mode": (["smoothstep", "linear"],),
        }}

    RETURN_TYPES = ("MASK",)
    RETURN_NAMES = ("渐变融合遮罩",)
    FUNCTION = "run"
    CATEGORY = "ChenGuo / 遮罩处理"

    @staticmethod
    def _distance_inside(binary):
        import numpy as np

        array = np.ascontiguousarray(binary.astype(np.uint8, copy=False))
        if not array.any():
            return np.zeros(array.shape, dtype=np.float32)
        if array.all():
            return np.full(array.shape, np.inf, dtype=np.float32)

        try:
            import cv2
            return cv2.distanceTransform(array, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
        except ImportError:
            try:
                from scipy.ndimage import distance_transform_edt
                return distance_transform_edt(array).astype(np.float32)
            except ImportError as exc:
                raise RuntimeError(
                    "ChenGuo+遮罩内部渐变融合需要 OpenCV (cv2) 或 SciPy；"
                    "ComfyUI-Impact-Pack 环境通常已有 OpenCV。"
                ) from exc

    def run(self, mask, blend_width, blend_mode):
        import numpy as np

        if mask.ndim == 2:
            mask = mask.unsqueeze(0)
        if mask.ndim != 3:
            raise ValueError("输入 MASK 必须是 [B,H,W] 或 [H,W]")

        binary = (mask >= 0.5)
        if int(blend_width) == 0:
            return (binary.to(dtype=mask.dtype),)

        width = float(blend_width)
        out = []
        for i in range(binary.shape[0]):
            inside = binary[i].detach().to('cpu').numpy()
            dist = self._distance_inside(inside)
            t = np.clip(dist / width, 0.0, 1.0).astype(np.float32)
            if blend_mode == "smoothstep":
                t = t * t * (3.0 - 2.0 * t)
            t[~inside] = 0.0
            out.append(torch.from_numpy(np.ascontiguousarray(t)))

        result = torch.stack(out, dim=0).to(device=mask.device, dtype=mask.dtype)
        return (result,)


def _segs_mask(segs, height, width):
    source_h, source_w = map(int, segs[0])
    combined = np.zeros((source_h, source_w), dtype=np.float32)
    for seg in segs[1]:
        cropped = seg.cropped_mask
        if isinstance(cropped, torch.Tensor):
            cropped = cropped.detach().to("cpu").numpy()
        cropped = np.asarray(cropped, dtype=np.float32)
        while cropped.ndim > 2:
            cropped = cropped.max(axis=0)

        x1, y1, x2, y2 = map(int, seg.crop_region)
        dst_x1 = max(0, x1)
        dst_y1 = max(0, y1)
        dst_x2 = min(source_w, x2)
        dst_y2 = min(source_h, y2)
        if dst_x1 >= dst_x2 or dst_y1 >= dst_y2:
            continue
        src_x1 = dst_x1 - x1
        src_y1 = dst_y1 - y1
        src_x2 = src_x1 + dst_x2 - dst_x1
        src_y2 = src_y1 + dst_y2 - dst_y1
        combined[dst_y1:dst_y2, dst_x1:dst_x2] = np.maximum(
            combined[dst_y1:dst_y2, dst_x1:dst_x2],
            cropped[src_y1:src_y2, src_x1:src_x2],
        )

    if (source_h, source_w) != (height, width):
        tensor = torch.from_numpy(combined).view(1, 1, source_h, source_w)
        combined = F.interpolate(tensor, size=(height, width), mode="bilinear", align_corners=False)[0, 0].numpy()
    return combined


def _tile_starts(start, end, tile_size, image_size, min_overlap):
    length = end - start
    if length <= tile_size:
        centered = int(round((start + end - tile_size) / 2))
        return [min(max(centered, 0), image_size - tile_size)]

    stride = max(1, tile_size - min_overlap)
    count = math.ceil((length - tile_size) / stride) + 1
    distance = length - tile_size
    return [int(round(start + distance * index / (count - 1))) for index in range(count)]


def _crop_region(width, height, bbox, crop_factor):
    x1, y1, x2, y2 = bbox
    crop_w = min(width, max(x2 - x1, int(round((x2 - x1) * crop_factor))))
    crop_h = min(height, max(y2 - y1, int(round((y2 - y1) * crop_factor))))
    center_x = (x1 + x2) / 2
    center_y = (y1 + y2) / 2
    crop_x1 = min(max(int(round(center_x - crop_w / 2)), 0), width - crop_w)
    crop_y1 = min(max(int(round(center_y - crop_h / 2)), 0), height - crop_h)
    return (crop_x1, crop_y1, crop_x1 + crop_w, crop_y1 + crop_h)


class ChenGuoMaskTileSEGS:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "images": ("IMAGE",),
            "filter_in_segs": ("SEGS",),
            "bbox_size": ("INT", {"default": 896, "min": 64, "max": 4096, "step": 8}),
            "crop_factor": ("FLOAT", {"default": 1.5, "min": 1.0, "max": 10.0, "step": 0.05}),
            "min_overlap": ("INT", {"default": 128, "min": 0, "max": 2048, "step": 8}),
            "max_overlap": ("INT", {"default": 256, "min": 0, "max": 4096, "step": 8}),
        }}

    RETURN_TYPES = ("SEGS",)
    RETURN_NAMES = ("SEGS",)
    FUNCTION = "run"
    CATEGORY = "ChenGuo / 遮罩处理"

    def run(self, images, filter_in_segs, bbox_size, crop_factor, min_overlap, max_overlap):
        if images.ndim != 4 or images.shape[0] != 1:
            raise ValueError("ChenGuo 遮罩分块节点要求单张 IMAGE。")

        height, width = map(int, images.shape[1:3])
        if not filter_in_segs[1]:
            return (((height, width), []),)

        target = _segs_mask(filter_in_segs, height, width)
        target_binary = target > 0
        labels, component_count = scipy.ndimage.label(target_binary, structure=np.ones((3, 3), dtype=np.uint8))
        if component_count == 0:
            return (((height, width), []),)

        tile_w = min(int(bbox_size), width)
        tile_h = min(int(bbox_size), height)
        overlap_x = min(max(0, int(min_overlap)), max(0, tile_w - 1))
        overlap_y = min(max(0, int(min_overlap)), max(0, tile_h - 1))
        bboxes = []
        seen = set()
        for component in range(1, component_count + 1):
            ys, xs = np.nonzero(labels == component)
            x_start, x_end = int(xs.min()), int(xs.max()) + 1
            y_start, y_end = int(ys.min()), int(ys.max()) + 1
            starts_x = _tile_starts(x_start, x_end, tile_w, width, overlap_x)
            starts_y = _tile_starts(y_start, y_end, tile_h, height, overlap_y)
            for y1 in starts_y:
                for x1 in starts_x:
                    bbox = (x1, y1, x1 + tile_w, y1 + tile_h)
                    if bbox not in seen and target_binary[y1:y1 + tile_h, x1:x1 + tile_w].any():
                        seen.add(bbox)
                        bboxes.append(bbox)

        owners = np.full((height, width), -1, dtype=np.int32)
        best_distance = np.full((height, width), np.inf, dtype=np.float32)
        for index, (x1, y1, x2, y2) in enumerate(bboxes):
            candidate = target_binary[y1:y2, x1:x2]
            center_x = (x1 + x2 - 1) / 2
            center_y = (y1 + y2 - 1) / 2
            xs = np.arange(x1, x2, dtype=np.float32) - center_x
            ys = np.arange(y1, y2, dtype=np.float32) - center_y
            distance = ys[:, None] * ys[:, None] + xs[None, :] * xs[None, :]
            current = best_distance[y1:y2, x1:x2]
            update = candidate & (distance < current)
            current[update] = distance[update]
            owners[y1:y2, x1:x2][update] = index

        uncovered = target_binary & (owners < 0)
        if uncovered.any():
            raise RuntimeError(f"ChenGuo 遮罩分块未覆盖 {int(uncovered.sum())} 个目标像素。")

        prototype = filter_in_segs[1][0]
        radius = max(0, int(max_overlap)) / 2.0
        result = []
        for index, bbox in enumerate(bboxes):
            x1, y1, x2, y2 = bbox
            core = owners[y1:y2, x1:x2] == index
            if not core.any():
                continue
            if radius > 0:
                active = scipy.ndimage.distance_transform_edt(~core) <= radius
            else:
                active = core
            effective = target[y1:y2, x1:x2] * active
            if not np.any(effective):
                continue

            crop = _crop_region(width, height, bbox, float(crop_factor))
            cx1, cy1, cx2, cy2 = crop
            cropped_mask = np.zeros((cy2 - cy1, cx2 - cx1), dtype=np.float32)
            rel_x = x1 - cx1
            rel_y = y1 - cy1
            cropped_mask[rel_y:rel_y + tile_h, rel_x:rel_x + tile_w] = effective
            result.append(prototype._replace(
                cropped_image=None,
                cropped_mask=cropped_mask,
                confidence=1.0,
                crop_region=crop,
                bbox=bbox,
                control_net_wrapper=None,
            ))

        return (((height, width), result),)


class ChenGuoBooleanSelector:
    OPTION_LIMIT = 8

    @classmethod
    def INPUT_TYPES(cls):
        required = {
            "master_switch": ("BOOLEAN", {"default": True, "label_on": "开启", "label_off": "关闭"}),
            "selection_mode": (["多选多", "多选一"],),
            "option_count": ("INT", {"default": 3, "min": 1, "max": cls.OPTION_LIMIT, "step": 1}),
            "option_labels": ("STRING", {"default": "选项 1\n选项 2\n选项 3", "multiline": True}),
        }
        for index in range(1, cls.OPTION_LIMIT + 1):
            required[f"option_{index}"] = (
                "BOOLEAN",
                {"default": index == 1, "label_on": "开启", "label_off": "关闭"},
            )
        return {"required": required}

    RETURN_TYPES = ("BOOLEAN",) * OPTION_LIMIT
    RETURN_NAMES = tuple(f"选项 {index}" for index in range(1, OPTION_LIMIT + 1))
    FUNCTION = "select"
    CATEGORY = "ChenGuo/逻辑"

    def select(self, master_switch, selection_mode, option_count, option_labels, **options):
        labels = [label.strip() for label in option_labels.splitlines() if label.strip()]
        count = min(max(len(labels), 1), self.OPTION_LIMIT)
        values = [bool(options[f"option_{index}"]) if index <= count else False
                  for index in range(1, self.OPTION_LIMIT + 1)]

        if not master_switch:
            return (False,) * self.OPTION_LIMIT

        if selection_mode == "多选一":
            selected = next((index for index, value in enumerate(values) if value), None)
            values = [index == selected for index in range(self.OPTION_LIMIT)]

        return tuple(values)


NODE_CLASS_MAPPINGS = {
    "ChenGuoPrepareOutpaintCanvas": ChenGuoPrepareOutpaintCanvas,
    "ChenGuoRestoreOutpaintSeamMask": ChenGuoRestoreOutpaintSeamMask,
    "ChenGuoMaskInnerFeather": ChenGuoMaskInnerFeather,
    "ChenGuoMaskTileSEGS": ChenGuoMaskTileSEGS,
    "ChenGuoBooleanSelector": ChenGuoBooleanSelector,
    "ChenGuoPresetPrompt": ChenGuoPresetPrompt,
    "ChenGuoLoadImageWithMask": ChenGuoLoadImageWithMask,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ChenGuoPrepareOutpaintCanvas": "ChenGuo+自动画布比例适配与补边遮罩",
    "ChenGuoRestoreOutpaintSeamMask": "ChenGuo+高清回拼与接缝重绘遮罩",
    "ChenGuoMaskInnerFeather": "ChenGuo+遮罩内部渐变融合",
    "ChenGuoMaskTileSEGS": "ChenGuo+遮罩自适应分块与重叠限制",
    "ChenGuoBooleanSelector": "ChenGuo+布尔选项开关",
}

NODE_DISPLAY_NAME_MAPPINGS["ChenGuoPresetPrompt"] = "ChenGuo+预设提示词"
NODE_DISPLAY_NAME_MAPPINGS["ChenGuoLoadImageWithMask"] = "ChenGuo+加载图像与已有遮罩"

WEB_DIRECTORY = "./web"
