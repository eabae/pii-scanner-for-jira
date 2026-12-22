// 프로젝트 검색: 이름·키에 대해 대소문자 무시 부분 일치.
// 한글은 NFC로 정규화해 조합형(NFD) 입력과 완성형 이름도 맞춘다.
// React·DOM 의존이 없어 .mjs로 두어 node:test에서 바로 import한다 (tests/projectFilter.test.js).

export function normalize(s) {
  return String(s ?? '').normalize('NFC').toLocaleLowerCase().trim();
}

// 순위: 키 정확히 일치 > 키 접두 > 이름 접두 > 이름 단어 접두 > 키·이름 포함. 같은 순위는 원래 순서 유지.
export function filterProjects(projects, query) {
  const list = Array.isArray(projects) ? projects : [];
  const q = normalize(query);
  if (!q) return list;
  const ranked = [];
  list.forEach((p, i) => {
    const key = normalize(p?.key);
    const name = normalize(p?.name);
    let rank = -1;
    if (key === q) rank = 0;
    else if (key.startsWith(q)) rank = 1;
    else if (name.startsWith(q)) rank = 2;
    else if (name.split(/[\s\-_/()[\]·.]+/).some(w => w && w.startsWith(q))) rank = 3;
    else if (key.includes(q) || name.includes(q)) rank = 4;
    if (rank >= 0) ranked.push({ p, rank, i });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return ranked.map(x => x.p);
}
