// 파일 내려받기 (감사 로그 CSV·준수 보고서 CSV·첨부파일 일괄 다운로드 ZIP 공용)
// Forge Custom UI iframe은 sandbox에 allow-downloads가 있어 사용자 동작(클릭)으로 시작한 다운로드만 된다.
// 새 창(popup)은 막혀 있으므로 Blob URL + <a download>로 같은 창에서 받는다. 앱 서버를 거치지 않는다.
export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 큰 파일은 저장이 시작되기까지 시간이 걸릴 수 있어 넉넉히 둔 뒤 해제한다
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadText(text, fileName, type = 'text/csv;charset=utf-8') {
  downloadBlob(new Blob([text], { type }), fileName);
}
