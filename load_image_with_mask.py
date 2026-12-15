import os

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
        return inputs

    RETURN_NAMES = ("图像", "遮罩")
    CATEGORY = "ChenGuo/图像"

    def load_image(self, image, mask_image="无"):
        return super().load_image(image)

    @classmethod
    def IS_CHANGED(cls, image, mask_image="无"):
        return super().IS_CHANGED(image)

    @classmethod
    def VALIDATE_INPUTS(cls, image, mask_image="无"):
        valid = super().VALIDATE_INPUTS(image)
        if valid is not True:
            return valid
        if mask_image != "无":
            return "遮罩尚未导入 MaskEditor，请重新选择遮罩文件。"
        return True
