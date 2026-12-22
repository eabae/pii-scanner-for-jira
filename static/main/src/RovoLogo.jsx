import React from 'react';

// Rovo 공식 아이콘. @atlaskit/logo 23.4.1 의 RovoIcon(dist/es2019/artifacts/logo-components/rovo/icon.js)
// SVG 경로를 그대로 옮겼다. 패키지를 직접 쓰지 않는 이유(번들 +64 kB gzip, 런타임 <style> 주입)는 decisions.md 31.
// 모양·색을 바꾸지 않는다. 색은 원본의 CSS 변수 기본값(brand appearance)이다.
export default function RovoLogo({ size = 16 }) {
  return (
    <svg className="rovo-logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="#1868db" fillRule="evenodd" clipRule="evenodd" d="m13.227 16.789-7.154 4.169-3.403-1.96a2.72 2.72 0 0 1-1.362-2.355V7.366c0-.973.518-1.87 1.361-2.354l6.044-3.487-.038.114a3.6 3.6 0 0 0-.172 1.088v9.278c0 1.274.68 2.45 1.786 3.085z" />
      <path fill="#6a9a23" fillRule="evenodd" clipRule="evenodd" d="m11.296 15.671-7.193 4.153 6.607 3.812a2.73 2.73 0 0 0 2.676.026l.048-.033a2.73 2.73 0 0 0 1.232-1.525 2.7 2.7 0 0 0 .127-.822v-3.594z" />
      <path fill="#af59e1" fillRule="evenodd" clipRule="evenodd" d="m21.477 5.003-4.404-2.539-5.904 4.89 2.69 1.556a3.56 3.56 0 0 1 1.785 3.086v9.277a3.6 3.6 0 0 1-.21 1.202l6.044-3.486a2.71 2.71 0 0 0 1.362-2.355V7.357c0-.97-.521-1.87-1.363-2.354" />
      <path fill="#fca700" fillRule="evenodd" clipRule="evenodd" d="M12.74 8.266 9.353 6.312V2.718c0-.283.044-.56.127-.821A2.73 2.73 0 0 1 10.71.372V.37a.4.4 0 0 0 .048-.033 2.73 2.73 0 0 1 2.676.026l6.499 3.75z" />
    </svg>
  );
}
