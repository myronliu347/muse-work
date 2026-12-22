import React from "react";
import { useMuseTheme } from "../../ui/theme";
import museM from "../../assets/muse-m.png";
import "../../styles/WelcomeView.css";

export interface WelcomeViewProps {
  isAuthenticated: boolean;
  hasDirectConnectConfig: boolean;
  onLogin: () => void;
  /** When true, skip the full-height flex shell (parent owns centering). */
  embedded?: boolean;
  /** @deprecated Prompt cards were removed; kept for caller compatibility. */
  onSelectPrompt?: (text: string) => void;
}

const WelcomeView: React.FC<WelcomeViewProps> = ({
  isAuthenticated,
  hasDirectConnectConfig,
  onLogin,
  embedded = false,
}) => {
  const { effective } = useMuseTheme();
  const showLogo = effective !== "light";
  const showLogin = !isAuthenticated && !hasDirectConnectConfig;
  const inner = (
    <div className="welcome-view">
      <h1 className="welcome-headline" data-testid="welcome-headline">
        {showLogo ? (
          <img
            src={museM}
            alt=""
            className="welcome-headline-logo"
            width={64}
            height={64}
            draggable={false}
          />
        ) : null}
        今天想让我帮你做些什么？
      </h1>
      {showLogin && (
        <div className="welcome-login" data-testid="welcome-login">
          <div className="welcome-login-hint">登录后即可开始使用~</div>
          <button type="button" className="welcome-login-btn" onClick={onLogin}>
            登 录
          </button>
        </div>
      )}
    </div>
  );

  if (embedded) return inner;

  return (
    <div className="welcome-view-shell" data-testid="welcome-view">
      {inner}
    </div>
  );
};

export default WelcomeView;
