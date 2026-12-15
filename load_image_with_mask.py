import hashlib
import os

import numpy as np
import torch
from PIL import Image, ImageOps

import folder_paths
from nodes import LoadImage


class ChenGuoLoadImageWithMask(LoadImage):
    @classmethod
    def INPUT_TYPES(cls):
        inputs = super().INPUT_TYPES()
        input_dir = folder_paths.get_input_directory()
        mask_dir = os.path.join(folder_paths.get_output_directory(), "mask")
        masks = [f for f in os.listdir(input_dir) if os.path.isfile(os.path.join(input_dir, f))]
        masks = folder_paths.filter_files_content_types(masks, ["image"])
        if os.path.isdir(mask_dir):
            output_masks = [f for f in os.listdir(mask_dir) if os.path.isfile(os.path.join(mask_dir, f))]
            output_masks = folder_paths.filter_files_content_types(output_masks, ["image"])
            masks.extend(f"mask/{f} [output]" for f in output_masks)
        inputs["required"]["mask_image"] = (["无"] + sorted(masks),)
        inputs["optional"] = {"source_image": ("STRING", {"default": ""})}
        return inputs

    RETURN_NAMES = ("图像", "遮罩")
    CATEGORY = "ChenGuo/图像"

    def load_image(self, image, mask_image="无", source_image=""):
        edited_pixels, drawn_mask = super().load_image(image)
        pixels = super().load_image(source_image)[0] if source_image else edited_pixels
        if pixels.shape[:3] != edited_pixels.shape[:3]:
            raise ValueError("原图与编辑后的遮罩尺寸不一致。")
        if mask_image == "无":
            return pixels, drawn_mask

        mask_path = folder_paths.get_annotated_filepath(mask_image)
        with Image.open(mask_path) as file:
            mask = ImageOps.exif_transpose(file).convert("L")

        width, height = pixels.shape[2], pixels.shape[1]
        mask_width, mask_height = mask.size
        if mask_width * height != width * mask_height:
            raise ValueError(f"遮罩画幅比例与图像不匹配：图像 {width}x{height}，遮罩 {mask_width}x{mask_height}。")
        if mask.size != (width, height):
            mask = mask.resize((width, height), Image.Resampling.NEAREST)
        binary = np.asarray(mask) >= 128
        result = torch.from_numpy(binary.copy()).to(device=pixels.device, dtype=pixels.dtype).unsqueeze(0)
        return pixels, result

    @classmethod
    def IS_CHANGED(cls, image, mask_image="无", source_image=""):
        digest = hashlib.sha256(super().IS_CHANGED(image).encode())
        if source_image:
            digest.update(super().IS_CHANGED(source_image).encode())
        if mask_image != "无":
            mask_path = folder_paths.get_annotated_filepath(mask_image)
            with open(mask_path, "rb") as file:
                digest.update(file.read())
        return digest.hexdigest()

    @classmethod
    def VALIDATE_INPUTS(cls, image, mask_image="无", source_image=""):
        valid = super().VALIDATE_INPUTS(image)
        if valid is not True:
            return valid
        if source_image:
            valid = super().VALIDATE_INPUTS(source_image)
            if valid is not True:
                return valid
        if mask_image != "无" and not folder_paths.exists_annotated_filepath(mask_image):
            return f"无效的遮罩文件：{mask_image}"
        return True
