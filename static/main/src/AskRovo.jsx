import React, { useEffect, useState } from 'react';
import { rovo } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import { rovoOpenPayload } from './rovoPrompt.mjs';
import RovoLogo from './RovoLogo';

// Rovo가 켜져 있는지는 사이트(테넌트) 단위라 한 번만 묻는다.
// isEnabled가 false이거나 실패하면(옛 호스트·지원하지 않는 모듈) 버튼을 그리지 않는다 (decisions.md 28).
let enabledPromise = null;
function rovoEnabled() {
  if (!enabledPromise) {
    enabledPromise = Promise.resolve()
      .then(() => rovo.isEnabled())
      .then((v) => v === true)
      .catch(() => false);
  }
  return enabledPromise;
}

/** prompt가 없으면(값을 아직 모름) 버튼을 끈다. 질문 문구는 rovoPrompt.mjs가 만든다(값은 넣지 않는다). */
export default function AskRovo({ prompt, className = 'tbar-btn' }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState({ opening: false, error: false });

  useEffect(() => {
    let alive = true;
    rovoEnabled().then((v) => { if (alive) setEnabled(v); });
    return () => { alive = false; };
  }, []);

  if (!enabled) return null;

  const onClick = async () => {
    if (!prompt) return;
    setState({ opening: true, error: false });
    try {
      await rovo.open(rovoOpenPayload(prompt));
      setState({ opening: false, error: false });
    } catch {
      setState({ opening: false, error: true });
    }
  };

  return (
    <>
      <button type="button" className={`${className} ask-rovo no-print`} onClick={onClick} disabled={!prompt || state.opening} title={t('rovo.buttonTitle')}>
        <RovoLogo />
        <span>{t('rovo.button')}</span>
      </button>
      {state.error && <span className="ask-rovo-error no-print" role="alert">{t('rovo.openFailed')}</span>}
    </>
  );
}
