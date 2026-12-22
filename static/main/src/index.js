import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { view } from '@forge/bridge';
import { applyJiraLocale } from './i18n';
import App from './App';
import Settings from './Settings';
import { screenOf, panelIssueOf } from './screen.mjs';
import { isDevelopmentContext } from './devMode.mjs';

// 같은 번들을 메인 화면(전역 페이지), 이슈 패널, 관리자 설정 화면이 함께 쓴다 (screen.mjs).
// Jira 사용자 언어를 먼저 적용한 뒤 화면을 그려 언어가 바뀌며 깜빡이지 않게 한다.
function Root() {
  const [screen, setScreen] = useState(null); // { name: 'page' | 'panel' | 'admin', issueId, devMode }
  useEffect(() => {
    // view.getContext가 없거나 동기로 던져도 화면이 죽지 않게 Promise 안에서 부른다
    Promise.resolve()
      .then(() => view.getContext())
      .then(async ctx => {
        await applyJiraLocale(ctx?.locale);
        setScreen({ name: screenOf(ctx), issueId: panelIssueOf(ctx), devMode: isDevelopmentContext(ctx) });
      })
      .catch(() => setScreen({ name: 'page', issueId: null, devMode: false }));
  }, []);
  if (screen === null) return null;
  if (screen.name === 'admin') return <Settings devMode={screen.devMode} />;
  return <App mode={screen.name === 'panel' ? 'panel' : 'page'} panelIssueId={screen.issueId} devMode={screen.devMode} />;
}

ReactDOM.createRoot(document.getElementById('root')).render(<Root />);
