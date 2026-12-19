import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

export default function NotFound() {
  return <section className="page-state"><span className="eyebrow">404</span><h1 className="text-2xl font-semibold">找不到这个页面</h1><p className="text-loom-dim">链接可能已失效，返回首页继续对话。</p><Link className="btn primary" to="/"><ArrowLeft size={16} />返回首页</Link></section>;
}
