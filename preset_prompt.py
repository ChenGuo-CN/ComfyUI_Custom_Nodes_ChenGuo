import json


class ChenGuoPresetPrompt:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "presets": ("STRING", {"default": "[]", "multiline": True}),
            "selected_names": ("STRING", {"default": "[]", "multiline": True}),
            "prefix": ("STRING", {"default": ""}),
            "suffix": ("STRING", {"default": ""}),
        }}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("提示词",)
    FUNCTION = "run"
    CATEGORY = "ChenGuo/提示词"

    def run(self, presets, selected_names, prefix, suffix):
        entries = json.loads(presets)
        names = json.loads(selected_names)
        if not isinstance(entries, list) or not isinstance(names, list):
            raise ValueError("预设提示词和已选名称必须是列表。")
        prompts = {entry["name"]: entry["prompt"] for entry in entries}
        parts = [f"{prefix}{prompts[name]}{suffix}" for name in names if name in prompts]
        result = ""
        for part in parts:
            if result:
                result += " " if result.rstrip().endswith(",") else ", "
            result += part
        if result and not result.rstrip().endswith(","):
            result += ","
        return (result,)
