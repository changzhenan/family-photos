import { useState, type FormEvent } from "react";
import { Lock } from "lucide-react";
import { login } from "../lib/api";
import type { SessionState } from "../types";

interface LoginViewProps {
  onSuccess: (session: SessionState) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError("请输入账号和密码");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const session = await login(username.trim(), password);
      onSuccess(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/icon.svg" alt="家庭相册" className="login-card__logo" />
        <h1 className="login-card__title">家庭相册</h1>
        <p className="login-card__sub">珍藏家人的每一个瞬间</p>

        <form className="login-form" onSubmit={handleSubmit}>
          <input
            className="apple-input"
            type="text"
            placeholder="账号"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={submitting}
          />
          <input
            className="apple-input"
            type="password"
            placeholder="密码"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
          />
          {error && <div className="login-error">{error}</div>}
          <button className="apple-btn-primary" type="submit" disabled={submitting}>
            {submitting ? "正在登录..." : "登录"}
          </button>
        </form>

        <div className="login-hint">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Lock size={12} />
            <span>私密相册 · 仅限家庭成员浏览</span>
          </div>
        </div>
      </div>
    </div>
  );
}
