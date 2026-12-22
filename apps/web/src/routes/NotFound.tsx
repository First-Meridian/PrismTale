import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { BrandMark } from "../components/BrandMark";

export default function NotFound() {
  return (
    <section className="page-state">
      <BrandMark size={44} />
      <h1 className="page-title">找不到这个页面</h1>
      <p className="text-ui-dim">链接可能已失效，返回首页继续对话。</p>
      <Link className="btn primary mt-3" to="/">
        <ArrowLeft size={16} />返回首页
      </Link>
    </section>
  );
}
