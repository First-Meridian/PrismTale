import type { MaterialKind } from "./api";

export const materialKinds: Record<MaterialKind, { label: string; path: string; placeholder: string; description: string }> = {
  character: { label: "角色卡", path: "/characters", placeholder: "身份、背景、性格、说话方式、与其他角色的关系…",
    description: "同一张卡可用于用户身份或参与角色，不指定主角色。" },
  world_background: { label: "世界观与背景设定", path: "/materials/world", placeholder: "时代、地域、世界规则、势力关系、背景事件、当前场景…",
    description: "定义故事中的事实、规则与背景，不处理角色名字占位符。" },
  writing_style: { label: "文风及示例", path: "/materials/style", placeholder: "叙事视角、语气、节奏、描写偏好、参考示例与不希望出现的表达…",
    description: "定义表达方式，可在正文中直接附参考段落。示例作为资料，不追加成聊天消息。" },
  guidance: { label: "常用指导词", path: "/materials/guidance", placeholder: "例如：放慢叙事节奏，重点刻画环境细节与人物微表情，暂不推进核心冲突…",
    description: "保存常用的本轮回复指导或修改重写要求，可在对话输入框与修改重写面板中随时选用填充。" },
};
