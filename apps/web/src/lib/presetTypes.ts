export type SpecInjection = { mode: string; anchor: string; depth: number; order?: number };

// v1 wire names: a SpecLayer contains SpecFragments; the UI calls these block/layer.
export type SpecFragment = {
  id: string;
  name: string;
  role: string;
  content: string;
  enabled: boolean;
  locked: boolean;
  order: number;
  tags: string[];
  fill_field?: string;
  injection?: SpecInjection | null;
  collapse?: string | null;
  frozen?: boolean | null;
};

export type SpecLayer = {
  id: string;
  name: string;
  enabled: boolean;
  injection: SpecInjection;
  collapse: string;
  tags: string[];
  fragments: SpecFragment[];
  fill_field?: string;
  display_order?: number;
};

export type SpecRuleScope = "prompt" | "display" | "both";

export type SpecRule = {
  id: string;
  name: string;
  find: string;
  replace: string;
  placement?: number[];
  scope?: SpecRuleScope;
  enabled: boolean;
  order?: number;
};

export type SpecTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: { kind: string; id: string };
  result_mode: string;
  enabled: boolean;
};

export type SpecTools = { mode: string; choice?: string; max_rounds?: number; bindings: SpecTool[] };

export type Spec = {
  name?: string;
  layers: SpecLayer[];
  protocol?: "tool_context" | "classic_chat";
  stream?: boolean;
  macro_mode?: "lenient" | "strict";
  prefill?: { enabled?: boolean; role?: string; text?: string };
  vars?: Record<string, string>;
  macros?: Record<string, string>;
  postprocess?: { strip_tags?: string[]; rules?: SpecRule[] };
  tools?: SpecTools;
  system_mode?: string;
  params?: Record<string, unknown>;
  reply_instruction_initialized?: boolean;
  reply_instruction_position_version?: number;
  turn_guidance_initialized?: boolean;
};
