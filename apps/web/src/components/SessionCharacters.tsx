import { Link } from "react-router-dom";
import type { CharacterCard, PresetDetail } from "../lib/api";
import { Select } from "./Select";

export function SessionCharacters({ cards, slots, disabled, userId, participantIds, onUser, onParticipants }: {
  cards: CharacterCard[]; slots?: PresetDetail["fill_slots"]; disabled: boolean;
  userId: string; participantIds: string[]; onUser: (id: string) => void; onParticipants: (ids: string[]) => void;
}) {
  const userSlot = slots?.user_profile;
  const participantSlot = slots?.character_profiles;
  return <fieldset className="space-y-3" disabled={disabled}>
    <legend className="font-medium text-sm mb-2">本会话角色</legend>
    <label className="field">用户身份<Select label="用户身份角色卡" value={userId} disabled={disabled || userSlot?.available === false}
      options={[{ value: "", label: "不使用身份卡" }, ...cards.map((card) => ({ value: card.id, label: card.name, description: (card.tags ?? []).join(" · "), disabled: participantIds.includes(card.id) }))]}
      onChange={onUser} /></label>
    {userSlot?.available === false && <p className="text-xs text-loom-dim">{userSlot.reason}</p>}
    <p className="text-xs text-loom-dim">参与角色（可多选，不设主角色）</p>
    <div className="character-picker">{cards.map((card) => <label key={card.id} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={participantIds.includes(card.id)} disabled={disabled || participantSlot?.available === false || card.id === userId}
        onChange={(event) => onParticipants(event.target.checked ? [...participantIds, card.id] : participantIds.filter((id) => id !== card.id))} />{card.name}
    </label>)}</div>
    {participantSlot?.available === false && <p className="text-xs text-loom-dim">{participantSlot.reason}</p>}
    {!cards.length && <p className="text-xs text-loom-dim">还没有角色卡，先到<Link to="/characters" className="text-button">资料库的角色分类</Link>新建或导入。</p>}
    <p className="text-xs text-loom-dim">选择完成后直接创建并冻结，角色卡内容只填入本会话副本；进入会话后也可在输入框随时开关出场角色或追加新角色。</p>
  </fieldset>;
}
