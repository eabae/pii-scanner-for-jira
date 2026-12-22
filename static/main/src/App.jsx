import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke, requestJira, router, view } from '@forge/bridge';
import { ViewIssueModal } from '@forge/jira-bridge';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import ProjectPicker from './ProjectPicker';
import AuditLog from './AuditLog';
import Report from './Report';
import { siteScope, restoreProject, saveProject, restoreTab, saveTab } from './lastView.mjs';
import IssueTextCard from './IssueTextCard';
import AskRovo from './AskRovo';
import { detailPrompt } from './rovoPrompt.mjs';
import { textScanResult, textSourceLine, mergeTextRows } from './issueTextRows.mjs';
import { isStaleResult } from './policyView.mjs';
import { targetsView, applyTargets } from './scanTargetsView.mjs';
import { diffView, diffShort } from './reuploadView.mjs';
import { BULK_LIMITS, selectDownloadable, checkBulkLimits, zipEntryNames, zipFileName, fetchFailureCode, receivedSizeCode, attachmentContentPath, auditPayload, buildZipParts } from './bulkDownload.mjs';
import { downloadBlob } from './download.mjs';
import { applyExceptions, canMarkException, effectiveResult, reasonError, withException, EXCEPTION_TYPES, MAX_REASON } from './exceptionsView.mjs';
// Forge CSP는 런타임에 주입되는 <style>과 data: 글꼴을 막으므로 Theming API 대신 정적 CSS 테마(legacy)를 쓰고,
// 아이콘 글꼴은 data: URI가 든 ag-theme-quartz.css 대신 no-font 테마 + 정적 woff2 파일(agGridFont.css)로 불러온다
import 'ag-grid-community/styles/ag-grid.css';
import 'ag-grid-community/styles/ag-theme-quartz-no-font.css';
import './agGridFont.css';
import './App.css';

// AG Grid v33 — 모듈 등록 필수
ModuleRegistry.registerModules([AllCommunityModule]);

// 스캔 상태 → 색 (이름은 번역 파일 status.<상태>)
const STATUS_META = {
  findings: { tone: 'red' },
  error: { tone: 'yellow' },
  unscannable: { tone: 'yellow' },
  unscanned: { tone: 'grey' },
  clean: { tone: 'green' },
  unsupported: { tone: 'muted' },
  off: { tone: 'off' }, // 스캔 대상 꺼짐 (결정 15)
  excepted: { tone: 'off' }, // 예외: 오탐·허용 (결정 17)
};
const statusLabel = (st) => i18n.t(`status.${st}`, { defaultValue: st });
// 패턴 이름: 패턴 ID로 번역, 커스텀 룰처럼 번역이 없으면 서버가 준 이름
const patternLabel = (id, fallback) => i18n.t(`patterns.${id}`, { defaultValue: fallback || id });
const GROUP_STATUS_ORDER = { findings: 0, problem: 1, unscanned: 2, clean: 3, excepted: 4, unsupported: 5, off: 6 };
const exceptionTypeLabel = (type) => i18n.t(`exception.type.${type}`, { defaultValue: type });

const SUPPORTED_FALLBACK = ['.txt', '.csv', '.tsv', '.log', '.json', '.md', '.xml', '.html', '.htm', '.xlsx', '.xls', '.pdf', '.docx', '.pptx', '.hwp', '.hwpx', '.zip'];

function extOf(name) {
  const n = String(name || '');
  const i = n.lastIndexOf('.');
  return i >= 0 ? n.slice(i).toLowerCase() : '';
}

function fileKind(name) {
  const e = extOf(name);
  if (['.xlsx', '.xls', '.csv', '.tsv'].includes(e)) return 'sheet';
  if (['.docx', '.hwp', '.hwpx', '.md', '.txt', '.log'].includes(e)) return 'doc';
  if (e === '.pdf') return 'pdf';
  if (e === '.pptx') return 'slide';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.bmp', '.svg'].includes(e)) return 'image';
  if (['.json', '.xml', '.html', '.htm'].includes(e)) return 'code';
  return 'other';
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

// 오류·경고 코드 → 사용자에게 보여줄 설명 (번역 파일 errors.* / errorsShort.* / warnings.*)
function describeError(code) {
  if (!code) return '';
  const key = String(code).split(' ')[0];
  if (i18n.exists(`errors.${key}`)) return i18n.t(`errors.${key}`);
  // 코드 모양(snake_case)이면 그대로, 예전에 저장된 예외 원문이면 일반 문장으로 (결정 40)
  return /^[a-z][a-z0-9_]*(:\d{3})?$/.test(key) ? String(code) : i18n.t('errors.scan_failed');
}
/**
 * 목록 리졸버(getProjects·getAttachments·getIssueAttachments) 실패 → 화면 언어의 문장 (결정 39).
 * 서버 원문(Jira 응답·예외 메시지)은 보여 주지 않는다. 모르는 코드는 fallback 코드의 문장.
 */
function listErrorMessage(data, fallback) {
  const code = String(data?.code || data?.error || '').split(' ')[0];
  return i18n.exists(`errors.${code}`) ? i18n.t(`errors.${code}`) : i18n.t(`errors.${fallback}`);
}
function shortError(code) {
  const key = String(code || '').split(' ')[0];
  return i18n.exists(`errorsShort.${key}`) ? i18n.t(`errorsShort.${key}`) : null;
}
function describeWarning(w) {
  const m = /^image_pages:(\d+)\/(\d+)$/.exec(w || '');
  if (m) return i18n.t('warnings.imagePages', { count: m[1], total: m[2] });
  const z = /^archive_skipped:(\d+)\/(\d+)$/.exec(w || '');
  return z ? i18n.t('warnings.archiveSkipped', { count: z[1], total: z[2] }) : (w || '');
}

// 삭제 확인 창에 보여줄 PII 상태 (건수만 — 탐지 값은 보여주지 않는다)
function piiStatusOf(a) {
  const r = effectiveResult(a); // 예외 행은 마지막 결과 기준
  if (r.status === 'findings') return { tone: 'red', text: i18n.t('main.delete.piiFindings', { count: r.totalFindings || 0 }) };
  if (r.status === 'clean') return { tone: 'green', text: i18n.t('main.delete.piiClean') };
  if (r.status === 'error' || r.status === 'unscannable') return { tone: 'yellow', text: i18n.t('main.delete.piiUnknown') };
  if (r.status === 'unsupported') return { tone: 'muted', text: i18n.t('main.delete.piiUnsupported') };
  return { tone: 'grey', text: i18n.t('main.delete.piiUnscanned') };
}

const DELETE_CHUNK = 10; // 리졸버 한 번에 최대 10개 (서버가 동시 2개씩 처리)
const TEXT_CHUNK = 10;   // 본문 일괄 스캔: 리졸버 한 번에 이슈 10개 (서버가 동시 2개씩 처리)

// 본문 행 상세 응답 → 상세 창 데이터 (마스킹 값은 화면 메모리에만)
function textDetailData(res) {
  if (!res?.ok) return { status: 'error', error: res?.code || 'scan_failed' };
  const tx = res.text || {};
  return { status: tx.status, error: tx.error, totalFindings: tx.total || 0, bySeverity: tx.bySeverity, scannedAt: tx.scannedAt, findings: res.findings || [], truncated: !!res.truncated };
}

function statusOrder(status) {
  const order = { findings: 0, error: 1, unscannable: 2, unscanned: 3, clean: 4, excepted: 5, unsupported: 6, off: 7 };
  return order[status] ?? 7;
}

// mode: 'page' (jira:globalPage — 프로젝트 선택·탭) | 'panel' (jira:issuePanel — 이 이슈의 본문 카드와 첨부파일만)
// 어느 화면인지는 index.js가 컨텍스트로 정한다 (screen.mjs).
// devMode: Forge development 환경일 때만 true (devMode.mjs). 스캔 로그 패널·build 번호는 이때만 그린다 (결정 32).
export default function App({ mode = 'page', panelIssueId = null, devMode = false }) {
  const isPanel = mode === 'panel';
  const { t } = useTranslation();
  const [projects, setProjects] = useState([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [loading, setLoading] = useState(false);
  // scanning 상태는 각 attachment row의 isScanning 필드로 관리 (AG Grid stale closure 방지)
  const [statusFilter, setStatusFilter] = useState('');
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [scanLog, setScanLog] = useState([]);   // 화면 로그 패널 (브라우저 콘솔 불필요, development에서만 보임)
  // 로그 패널이 없는 staging·production에서도 실패를 알리는 안내 줄 { text, isError } (결정 32)
  const [notice, setNotice] = useState(null);
  const gridRef = useRef(null);
  const selectedProjectRef = useRef('');
  useEffect(() => { selectedProjectRef.current = selectedProject; }, [selectedProject]);
  const scanFileRef = useRef(null); // AG Grid stale closure 방지용 ref
  // 마스킹 값 캐시 — 이 화면 메모리에만 있음. 새로고침·프로젝트 변경 시 비워짐, 서버에 저장 안 함
  const detailCacheRef = useRef(new Map());
  const [settingsPath, setSettingsPath] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [groupBy, setGroupBy] = useState(isPanel ? 'none' : 'issue'); // issue | status | none (이슈 패널은 이슈가 하나라 묶지 않는다)
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [supportedExts, setSupportedExts] = useState(SUPPORTED_FALLBACK);
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false); // 첨부파일 목록을 못 받았을 때만 '다시 시도' 표시
  // 삭제 확인 창: { targets: [att], phase: 'confirm' | 'running' | 'done', results: [] }
  const [deleteDialog, setDeleteDialog] = useState(null);
  const [exceptionDialog, setExceptionDialog] = useState(null); // { row, type, reason, phase: edit|saving, error }
  const askDeleteRef = useRef(null); // AG Grid stale closure 방지용 ref
  // 일괄 다운로드 창 (결정 35): { files, tooLarge, check, phase: confirm|running|ready|failed, done, results, zip, error }
  const [downloadDialog, setDownloadDialog] = useState(null);
  const downloadCancelRef = useRef(false);
  const [activeTab, setActiveTab] = useState('files'); // files | audit | report — 프로젝트 선택은 세 보기가 함께 쓴다
  const [auditRefresh, setAuditRefresh] = useState(0);
  // 이슈 본문 스캔 결과 (이슈별, 건수만): [{ id, key, summary, text, isScanning }]
  const [issueRows, setIssueRows] = useState([]);
  const scanTextRef = useRef(null); // AG Grid stale closure 방지용 ref
  const [canBackfill, setCanBackfill] = useState(false);
  const [backfillRunning, setBackfillRunning] = useState(false);
  // 스캔 대상 (관리자 설정). null이면 아직 모름 → 모두 켜진 것으로 그린다
  const [targetSettings, setTargetSettings] = useState(null);
  // 검사 기준 지문 { current, baseline } (결정 36). 결과가 이전 기준이면 결과 칸에 배지
  const [policyState, setPolicyState] = useState(null);
  const tv = targetsView(targetSettings);
  const loadTargets = useCallback(() => invoke('getScanTargets')
    .then(res => { if (res?.ok) setTargetSettings(res.scanTargets); })
    .catch(err => console.error('[PII Scanner UI] 스캔 대상 조회 실패:', err)), []);
  useEffect(() => { loadTargets(); }, [loadTargets]);

  // 앱 안 다운로드·삭제를 쓸 수 있는지 (결정 43): { key, allowed } | null(모름). 서버(getFileActionAccess)가 판정한다.
  // 버튼은 허용될 때만 켠다. 강제는 각 리졸버가 다시 하므로 화면 값은 표시용이다.
  const [fileAccess, setFileAccess] = useState(null);
  const accessKey = isPanel ? panelIssueId : selectedProject;
  useEffect(() => {
    if (!accessKey) { setFileAccess(null); return; }
    let live = true;
    setFileAccess(null);
    invoke('getFileActionAccess', isPanel ? { issueId: accessKey } : { projectKey: accessKey })
      .then(res => { if (live) setFileAccess({ key: accessKey, allowed: res?.allowed === true }); })
      .catch(err => { if (live) setFileAccess({ key: accessKey, allowed: false }); console.error('[PII Scanner UI] 다운로드·삭제 권한 조회 실패:', err); });
    return () => { live = false; };
  }, [isPanel, accessKey]);
  const canFileActions = fileAccess?.key === accessKey && fileAccess?.allowed === true;
  // 거부가 확인됐을 때만 안내 툴팁 (조회 중에는 버튼만 꺼 둔다)
  const fileActionDeniedTitle = fileAccess && fileAccess.key === accessKey && !fileAccess.allowed ? t('main.fileActions.notAllowed') : null;
  // 행별 버튼(AG Grid 셀)이 권한 변화를 바로 반영하도록 작업 칸을 다시 그린다
  useEffect(() => { gridRef.current?.api?.refreshCells?.({ columns: ['id'], force: true }); }, [canFileActions]);

  // 설정(관리자) 페이지 경로: /jira/settings/apps/{appId}/{envId} — 메인 화면에서 관리자에게만 링크 표시
  useEffect(() => {
    if (isPanel) return;
    Promise.all([view.getContext(), invoke('getViewerPermissions')])
      .then(([ctx, perm]) => {
        const m = /extension\/([0-9a-f-]+)\/([0-9a-f-]+)\//i.exec(ctx?.localId || '');
        if (m && perm?.isAdmin) setSettingsPath(`/jira/settings/apps/${m[1]}/${m[2]}`);
      })
      .catch(err => console.error('[PII Scanner UI] 설정 링크 준비 실패:', err));
  }, [isPanel]);

  // 메인 화면(globalPage)에서만 마지막 프로젝트·탭을 기억한다 (lastView.mjs). 이슈 패널·관리 페이지에서는 null.
  const lastScopeRef = useRef(null);
  const onProjectChangeRef = useRef(null);

  // 프로젝트 목록 로드 → 메인 화면이면 마지막으로 고른 프로젝트·탭 복원 (이슈 패널은 프로젝트 목록을 쓰지 않는다)
  useEffect(() => {
    if (isPanel) return;
    const ctxP = view.getContext().catch(() => null);
    invoke('getProjects')
      .then(async data => {
        if (data.error || data.success === false) { setError(listErrorMessage(data, 'projects_failed')); return; }
        const list = data.projects || [];
        setProjects(list);
        const scope = siteScope(await ctxP);
        lastScopeRef.current = scope;
        if (!scope) return;
        const tab = restoreTab(scope);
        if (tab) setActiveTab(tab);
        // 그 사이 사용자가 직접 고른 프로젝트가 있으면 덮어쓰지 않는다
        const saved = restoreProject(scope, list);
        if (saved && !selectedProjectRef.current) onProjectChangeRef.current?.(saved);
      })
      .catch(err => {
        console.error('[PII Scanner UI] getProjects error:', err);
        setError(i18n.t('errors.projects_failed'));
      });
  }, [isPanel]);

  // 첨부파일 로드
  // - 처음 선택: 목록을 비우고 로딩 화면을 보여준다.
  // - 새로고침(refresh): 표를 그대로 두고(검색어·필터·접힌 그룹·선택 유지) 목록과 스캔 상태만 다시 받는다. 파일을 다시 스캔하지 않는다.
  // 요청마다 번호를 매겨, 그 사이 프로젝트를 바꿨거나 더 새 요청이 있으면 늦게 온 응답은 버린다.
  const loadSeqRef = useRef(0);
  const loadAttachments = useCallback(async (projectKey, { refresh = false } = {}) => {
    const seq = ++loadSeqRef.current;
    const isStale = () => seq !== loadSeqRef.current || selectedProjectRef.current !== projectKey;
    if (refresh) setRefreshing(true); else setLoading(true);
    setError(null);
    setLoadFailed(false);
    try {
      // 이슈 패널: 이 이슈의 첨부파일만 (projectKey 자리에 이슈 ID가 들어 있다)
      const data = isPanel
        ? await invoke('getIssueAttachments', { issueId: projectKey })
        : await invoke('getAttachments', { projectKey });
      if (isStale()) return;
      if (data.error || data.success === false) { setError(listErrorMessage(data, 'list_failed')); setLoadFailed(true); return; }
      if (data.scanTargets) setTargetSettings(data.scanTargets);
      setPolicyState(data.policy || null);
      const fresh = data.attachments || [];
      const freshIssues = (data.issues || []).map(x => ({ ...x, isScanning: false }));
      // 본문 스캔 중인 이슈는 진행 표시를 유지
      setIssueRows(prev => {
        const scanningIds = new Set(prev.filter(x => x.isScanning).map(x => x.id));
        return freshIssues.map(x => (scanningIds.has(x.id) ? { ...x, isScanning: true, text: prev.find(y => y.id === x.id)?.text ?? x.text } : x));
      });
      if (refresh) {
        // 스캔 중인 행은 진행 표시와 직전 결과를 유지 (스캔이 끝나면 scanFile이 결과를 넣는다)
        setAttachments(prev => {
          const scanning = new Map(prev.filter(a => a.isScanning).map(a => [a.id, a]));
          return fresh.map(a => (scanning.has(a.id) ? { ...a, isScanning: true, scanResult: scanning.get(a.id).scanResult } : a));
        });
        // 마스킹 값 캐시: 없어진 파일, 결과가 바뀐(다른 곳에서 다시 스캔된) 파일은 버린다
        const byId = new Map(fresh.map(a => [a.id, a]));
        const textById = new Map(freshIssues.map(x => [`t:${x.id}`, x.text]));
        for (const [id, cached] of detailCacheRef.current) {
          if (id.startsWith('t:')) {
            const tx = textById.get(id);
            if (!tx || tx.status !== 'findings' || tx.scannedAt !== cached?.scannedAt) detailCacheRef.current.delete(id);
            continue;
          }
          const r = byId.get(id)?.scanResult;
          if (!r || r.status !== 'findings' || r.scannedAt !== cached?.scannedAt) detailCacheRef.current.delete(id);
        }
      } else {
        setAttachments(fresh);
      }
      setTruncated(!!data.truncated);
      if (Array.isArray(data.supportedExtensions)) setSupportedExts(data.supportedExtensions);
      const multi = (data.perIssue || []).filter(x => Number(x.split(':')[1]) > 1);
      addLog(i18n.t(refresh ? 'main.log.refreshed' : 'main.log.list', { issues: data.issueCount ?? '?', files: fresh.length })
        + (multi.length ? i18n.t('main.log.listMulti', { list: multi.join(', ') }) : '')
        + (data.truncated ? i18n.t('main.log.listTruncated') : ''));
    } catch (err) {
      if (isStale()) return;
      console.error('[PII Scanner UI] list error:', err);
      setError(i18n.t('errors.list_failed'));
      setLoadFailed(true);
    } finally {
      // 더 새 요청이 진행 중이면 그 요청이 상태를 정리한다
      if (seq === loadSeqRef.current) { setLoading(false); setRefreshing(false); }
    }
  }, [isPanel]);

  // 프로젝트 선택
  const onProjectChange = (key) => {
    selectedProjectRef.current = key; // 진행 중인 요청의 응답이 이전 프로젝트 것인지 바로 판단하도록
    setSelectedProject(key);
    saveProject(lastScopeRef.current, key); // 메인 화면에서만, 프로젝트 key만 저장
    detailCacheRef.current.clear();
    setSelectedIds([]);
    if (key) loadAttachments(key);
    else {
      loadSeqRef.current++; // 진행 중인 요청 무시
      setLoading(false); setRefreshing(false);
      setError(null); setLoadFailed(false);
      setAttachments([]);
      setIssueRows([]);
    }
  };
  onProjectChangeRef.current = onProjectChange;

  // 이슈 패널: 프로젝트 대신 이 이슈를 목록 대상으로 삼는다 (마지막 보기 기억 없음 — lastScopeRef는 null)
  useEffect(() => {
    if (isPanel && panelIssueId) onProjectChangeRef.current?.(panelIssueId);
  }, [isPanel, panelIssueId]);

  // 프로젝트 관리자·Jira 관리자만 프로젝트 본문 백필 버튼을 본다 (서버에서도 확인)
  useEffect(() => {
    setCanBackfill(false);
    if (isPanel || !selectedProject) return undefined;
    let alive = true;
    invoke('getAuditAccess', { projectKey: selectedProject })
      .then(res => { if (alive) setCanBackfill(!!res?.canView); })
      .catch(() => {});
    return () => { alive = false; };
  }, [isPanel, selectedProject]);

  // 현재 프로젝트 새로고침 (목록·스캔 상태만 다시 받음, 파일은 다시 스캔하지 않음)
  const refreshProject = () => {
    const key = selectedProjectRef.current;
    if (!key) return;
    if (activeTab === 'report') return; // 보고서는 '보고서 만들기'로 다시 만든다
    if (activeTab === 'audit') setAuditRefresh(n => n + 1);
    else loadAttachments(key, { refresh: true });
  };
  const busy = loading || refreshing;

  // 화면 로그 추가 헬퍼
  const addLog = useCallback((msg, isError = false) => {
    const ts = new Date().toLocaleTimeString();
    setScanLog(prev => [{ text: `[${ts}] ${msg}`, isError }, ...prev].slice(0, 20));
    // 화면 로그를 브라우저 콘솔에도 남기는 것은 개발 빌드에서만 (운영에서는 오류만 console.error)
    if (process.env.NODE_ENV !== 'production') console.log(`[PII Scanner UI] ${msg}`);
  }, []);

  // 이슈 팝업 (Jira 이슈 뷰 모달). 닫으면 목록 새로고침, 실패 시 새 탭으로 대체
  const openIssueModal = async (issueKey) => {
    try {
      const modal = new ViewIssueModal({
        context: { issueKey },
        onClose: () => { if (selectedProjectRef.current) loadAttachments(selectedProjectRef.current, { refresh: true }); },
      });
      await modal.open();
    } catch (err) {
      console.error('[PII Scanner UI] 이슈 팝업 실패, 새 탭으로 엽니다:', err);
      router.open(`/browse/${issueKey}`);
    }
  };

  // 개별 스캔 (ref에도 최신 버전 유지)
  // trigger: 감사 로그용 실행 방식 manual | bulk | retry (서버가 허용 목록으로 다시 확인)
  const scanFile = useCallback(async (att, trigger = 'manual') => {
    if (!att?.id) return;
    addLog(i18n.t('main.log.scanStart', { file: att.fileName }));
    // isScanning을 row data에 반영해야 AG Grid cellRenderer가 stale closure 없이 읽음
    setAttachments(prev =>
      prev.map(a => a.id === att.id ? { ...a, isScanning: true } : a)
    );
    try {
      const result = await invoke('scanAttachment', {
        attachmentId: att.id,
        fileName: att.fileName,
        issueId: att.issueKey,
        trigger,
      });
      if (result?.code === 'target_off') {
        // 설정에서 첨부파일 대상이 꺼졌다: 저장된 결과는 그대로 두고 대상을 다시 읽는다
        addLog(i18n.t('main.log.targetOff', { file: att.fileName }), true);
        setAttachments(prev => prev.map(a => (a.id === att.id ? { ...a, isScanning: false } : a)));
        loadTargets();
        return;
      }
      addLog(result?.error
        ? i18n.t('main.log.scanResultError', { file: att.fileName, status: statusLabel(result?.status), error: describeError(result.error) })
        : i18n.t('main.log.scanResult', { file: att.fileName, status: statusLabel(result?.status), count: result?.totalFindings ?? 0 }));
      const { findings, truncated: _truncated, ...summary } = result || {};
      if (summary.status === 'findings' && findings) {
        detailCacheRef.current.set(att.id, result);
      } else {
        detailCacheRef.current.delete(att.id);
      }
      setAttachments(prev =>
        prev.map(a => a.id === att.id ? { ...a, isScanning: false, scanResult: summary } : a)
      );
    } catch (err) {
      const msg = err?.message || String(err);
      addLog(i18n.t('main.log.exception', { message: msg }), true);
      setAttachments(prev =>
        prev.map(a =>
          a.id === att.id
            ? { ...a, isScanning: false, scanResult: { status: 'error', error: msg } }
            : a
        )
      );
    }
  }, [addLog, loadTargets]);

  // 이슈 본문 스캔 (요약·설명·댓글). 결과는 건수만 목록에 반영하고, 마스킹 값은 상세 캐시(화면 메모리)에만 둔다.
  const setIssueScanning = (issueId, on) => setIssueRows(prev => prev.map(x => (x.id === issueId ? { ...x, isScanning: on } : x)));
  const scanIssueText = useCallback(async (row, trigger = 'manual') => {
    if (!row?.issueId) return;
    const label = i18n.t('main.text.logName', { issue: row.issueKey });
    addLog(i18n.t('main.log.scanStart', { file: label }));
    setIssueScanning(row.issueId, true);
    try {
      const res = await invoke('scanIssueText', { issueId: row.issueId, trigger });
      if (res?.code === 'target_off') {
        addLog(i18n.t('main.log.targetOff', { file: label }), true);
        setIssueScanning(row.issueId, false);
        loadTargets();
        return;
      }
      const data = textDetailData(res);
      addLog(data.status === 'error'
        ? i18n.t('main.log.scanResultError', { file: label, status: statusLabel('error'), error: describeError(data.error) })
        : i18n.t('main.log.scanResult', { file: label, status: statusLabel(data.status), count: data.totalFindings }));
      if (data.status === 'findings') detailCacheRef.current.set(row.id, data); else detailCacheRef.current.delete(row.id);
      setIssueRows(prev => prev.map(x => (x.id === row.issueId ? { ...x, isScanning: false, text: res?.ok ? res.text : { status: 'error', error: data.error } } : x)));
    } catch (err) {
      const msg = i18n.t('main.log.exception', { message: err?.message || String(err) });
      addLog(msg, true);
      setNotice({ text: msg, isError: true });
      setIssueScanning(row.issueId, false);
    }
  }, [addLog, loadTargets]);
  useEffect(() => { scanTextRef.current = scanIssueText; }, [scanIssueText]);

  // 프로젝트 전체 본문 백필: 서버가 큐에 넣고 시간차를 두고 스캔한다 (댓글은 쓰지 않음)
  const runBackfill = async () => {
    const key = selectedProjectRef.current;
    if (!key || backfillRunning) return;
    setBackfillRunning(true);
    try {
      const res = await invoke('backfillProjectText', { projectKey: key });
      const msg = res?.ok
        ? i18n.t('main.text.backfillQueued', { count: res.queued }) + (res.truncated ? i18n.t('main.log.listTruncated') : '')
        : i18n.t('main.text.backfillFailed', { reason: describeError(res?.code) });
      addLog(msg, !res?.ok);
      setNotice({ text: msg, isError: !res?.ok });
    } catch (err) {
      const msg = i18n.t('main.text.backfillFailed', { reason: err?.message || String(err) });
      addLog(msg, true);
      setNotice({ text: msg, isError: true });
    } finally {
      setBackfillRunning(false);
    }
  };

  // 상세: 파일을 다시 스캔해서 마스킹 값을 받아온다 (서버에 저장되지 않음, 창을 닫으면 사라짐)
  const openDetail = useCallback(async (att, { force = false } = {}) => {
    const cached = !force && detailCacheRef.current.get(att.id);
    if (cached) {
      setDetail({ att, loading: false, data: cached, fromCache: true });
      return;
    }
    setDetail({ att, loading: true });
    addLog(i18n.t('main.log.detailRescan', { file: att.fileName }));
    if (att._text) {
      try {
        const res = await invoke('scanIssueText', { issueId: att.issueId, trigger: 'detail' });
        const data = textDetailData(res);
        if (data.status === 'findings') detailCacheRef.current.set(att.id, data); else detailCacheRef.current.delete(att.id);
        setDetail(cur => (cur && cur.att.id === att.id ? { att, loading: false, data } : cur));
        if (res?.ok) setIssueRows(prev => prev.map(x => (x.id === att.issueId ? { ...x, text: res.text } : x)));
      } catch (err) {
        const msg = err?.message || String(err);
        addLog(i18n.t('main.log.exception', { message: msg }), true);
        setDetail(cur => (cur && cur.att.id === att.id ? { att, loading: false, data: { status: 'error', error: msg } } : cur));
      }
      return;
    }
    try {
      const data = await invoke('getScanDetail', {
        attachmentId: att.id,
        fileName: att.fileName,
        issueId: att.issueId || att.issueKey,
      });
      if (data?.status === 'findings' && data.findings) detailCacheRef.current.set(att.id, data);
      else detailCacheRef.current.delete(att.id);
      setDetail(cur => (cur && cur.att.id === att.id ? { att, loading: false, data } : cur));
      // 목록에는 건수 요약만 반영 (마스킹 값은 목록 상태에 남기지 않음)
      const { findings, truncated: _truncated, ...summary } = data || {};
      setAttachments(prev => prev.map(a => (a.id === att.id ? { ...a, scanResult: summary } : a)));
      if (data?.status === 'error') addLog(i18n.t('main.log.detailError', { message: describeError(data.error) }), true);
    } catch (err) {
      const msg = err?.message || String(err);
      addLog(i18n.t('main.log.exception', { message: msg }), true);
      setDetail(cur => (cur && cur.att.id === att.id ? { att, loading: false, data: { status: 'error', error: msg } } : cur));
    }
  }, [addLog]);

  // 다운로드: 파일을 리졸버로 받지 않고, Jira 첨부파일 주소를 새 탭으로 연다.
  // 브라우저가 사용자의 Jira 로그인으로 직접 받으므로 Jira 권한이 그대로 적용된다. '/'로 시작하는 주소라 확인 창이 뜨지 않는다.
  // 열기 전에 서버(recordDownload)가 앱 안 다운로드 허용을 확인하고 감사 로그를 남긴다(결정 43). 거부되면 열지 않는다.
  const downloadFile = useCallback(async (att) => {
    if (!/^[0-9]+$/.test(String(att?.id || ''))) return;
    try {
      const check = await invoke('recordDownload', { attachmentId: att.id, issueId: att.issueId || att.issueKey });
      if (!check?.ok) {
        const msg = i18n.t('main.log.downloadDenied', { file: att.fileName, reason: describeError(check?.code || 'download_failed') });
        addLog(msg, true);
        setNotice({ text: msg, isError: true });
        if (check?.code === 'action_not_allowed') setFileAccess(cur => (cur ? { ...cur, allowed: false } : cur));
        return;
      }
      await router.open(`/rest/api/3/attachment/content/${att.id}`);
      addLog(i18n.t('main.log.download', { file: att.fileName }));
    } catch (err) {
      const msg = i18n.t('main.log.exception', { message: err?.message || String(err) });
      addLog(msg, true);
      setNotice({ text: msg, isError: true });
    }
  }, [addLog]);

  // 삭제 확인 창 열기 (개별·일괄 공통)
  const askDelete = useCallback((targets) => {
    if (!canFileActions) return;
    const list = (targets || []).filter(a => a?.id && !a._text && !a.isScanning);
    if (list.length) setDeleteDialog({ targets: list, phase: 'confirm', results: [] });
  }, [canFileActions]);
  useEffect(() => { askDeleteRef.current = askDelete; }, [askDelete]);

  // 삭제 실행: 10개씩 리졸버 호출, 파일별 결과를 모아 성공한 행만 목록에서 뺀다
  const runDelete = async () => {
    const targets = deleteDialog?.targets || [];
    if (!targets.length) return;
    setDeleteDialog(d => ({ ...d, phase: 'running' }));
    const ids = new Set(targets.map(a => a.id));
    setAttachments(prev => prev.map(a => (ids.has(a.id) ? { ...a, isDeleting: true } : a)));
    addLog(i18n.t('main.log.deleteStart', { count: targets.length }));

    const results = [];
    for (let i = 0; i < targets.length; i += DELETE_CHUNK) {
      const chunk = targets.slice(i, i + DELETE_CHUNK);
      try {
        const res = await invoke('deleteAttachments', {
          targets: chunk.map(a => ({ attachmentId: a.id, issueId: a.issueId || a.issueKey })),
        });
        const byId = new Map((res?.results || []).map(r => [String(r.attachmentId), r]));
        for (const a of chunk) {
          results.push({ att: a, ...(byId.get(a.id) || { ok: false, code: res?.code || 'delete_failed' }) });
        }
      } catch (err) {
        const msg = err?.message || String(err);
        for (const a of chunk) results.push({ att: a, ok: false, code: 'delete_failed', detail: msg });
      }
    }

    if (results.some(r => r.code === 'action_not_allowed')) setFileAccess(cur => (cur ? { ...cur, allowed: false } : cur));
    const deleted = new Set(results.filter(r => r.ok).map(r => r.att.id));
    for (const id of deleted) detailCacheRef.current.delete(id); // 마스킹 값 캐시도 비운다
    setAttachments(prev => prev.filter(a => !deleted.has(a.id)).map(a => (ids.has(a.id) ? { ...a, isDeleting: false } : a)));
    setSelectedIds(prev => prev.filter(id => !deleted.has(id)));
    setDetail(cur => (cur && deleted.has(cur.att.id) ? null : cur));
    for (const r of results) {
      if (r.ok) addLog(i18n.t(r.warning ? 'main.log.deletedWarn' : 'main.log.deleted', { file: r.att.fileName, issue: r.att.issueKey, reason: describeError(r.warning) }), !!r.warning);
      else addLog(i18n.t('main.log.deleteFailed', { file: r.att.fileName, issue: r.att.issueKey, reason: describeError(r.code) }), true);
    }
    const failed = results.filter(r => !r.ok || r.warning);
    if (failed.length) setDeleteDialog(d => ({ ...d, phase: 'done', results }));
    else setDeleteDialog(null);
    if (deleted.size && selectedProjectRef.current) loadAttachments(selectedProjectRef.current, { refresh: true });
  };

  // ─── 첨부파일 일괄 다운로드 (결정 35) ───
  // 파일은 브라우저가 requestJira(사용자 권한)로 하나씩 받아 화면에서 ZIP으로 묶는다. 앱 서버는 파일을 보지 않는다.
  // 받은 뒤 서버(recordBulkDownload)가 asUser로 소속을 확인하고 감사 로그를 남긴다. 확인된 파일만 ZIP에 넣는다.
  // 저장은 사용자가 "ZIP 저장"을 눌러야 시작된다 (iframe allow-downloads는 사용자 동작으로 시작한 다운로드만 허용).
  const askDownload = (rows) => {
    if (!canFileActions) return;
    const picked = selectDownloadable(rows);
    if (!picked.length) return;
    const check = checkBulkLimits(picked);
    setDownloadDialog({ files: check.files, tooLarge: check.tooLarge, check, phase: 'confirm', done: 0, results: [], zip: null, error: null });
  };

  const runDownload = async () => {
    const d = downloadDialog;
    const projectKey = selectedProjectRef.current;
    if (!d || !d.check.ok || !projectKey) return;
    downloadCancelRef.current = false;
    setDownloadDialog(cur => ({ ...cur, phase: 'running', done: 0 }));
    addLog(i18n.t('main.log.downloadStart', { count: d.files.length }));
    const results = d.tooLarge.map(att => ({ att, ok: false, code: 'file_too_large' }));
    const fetched = [];
    for (let i = 0; i < d.files.length; i++) {
      if (downloadCancelRef.current) break;
      const att = d.files[i];
      try {
        const res = await requestJira(attachmentContentPath(att.id), { headers: { Accept: '*/*' } });
        const code = fetchFailureCode(res.status);
        if (code) results.push({ att, ok: false, code });
        else {
          const bytes = new Uint8Array(await (await res.blob()).arrayBuffer());
          const sizeCode = receivedSizeCode(bytes.length, att.size);
          if (sizeCode) results.push({ att, ok: false, code: sizeCode });
          else fetched.push({ att, bytes });
        }
      } catch (err) {
        results.push({ att, ok: false, code: 'download_failed' });
        console.error('[PII Scanner UI] 첨부파일 받기 실패:', att.id, err?.message || err);
      }
      setDownloadDialog(cur => (cur ? { ...cur, done: i + 1 } : cur));
    }
    // 취소: 받은 내용을 버리고 저장·감사 기록 없이 닫는다 (사용자에게 넘긴 파일이 없음)
    if (downloadCancelRef.current) {
      addLog(i18n.t('main.log.downloadCanceled'));
      setDownloadDialog(null);
      return;
    }
    if (!fetched.length) {
      setDownloadDialog(cur => ({ ...cur, phase: 'failed', results, error: 'nothing_downloaded' }));
      return;
    }
    // 감사 기록 + 서버 확인. 기록되지 않으면 ZIP을 넘기지 않는다.
    let audit;
    try {
      audit = await invoke('recordBulkDownload', auditPayload(projectKey, fetched.map(f => f.att)));
    } catch (err) {
      audit = { ok: false, code: 'audit_record_failed' };
    }
    if (!audit?.ok) {
      addLog(i18n.t('main.log.downloadAuditFailed', { reason: describeError(audit?.code) }), true);
      setDownloadDialog(cur => ({ ...cur, phase: 'failed', results, error: audit?.code || 'audit_record_failed' }));
      return;
    }
    const verdict = new Map((audit.results || []).map(r => [String(r.attachmentId), r]));
    const included = [];
    for (const f of fetched) {
      const v = verdict.get(String(f.att.id));
      if (v?.ok) { included.push(f); results.push({ att: f.att, ok: true }); } else results.push({ att: f.att, ok: false, code: v?.code || 'audit_record_failed' });
    }
    if (!included.length) {
      setDownloadDialog(cur => ({ ...cur, phase: 'failed', results, error: 'nothing_downloaded' }));
      return;
    }
    const names = zipEntryNames(included.map(f => f.att));
    const blob = new Blob(buildZipParts(included.map((f, i) => ({ name: names[i], bytes: f.bytes }))), { type: 'application/zip' });
    const zip = { blob, name: zipFileName(projectKey), size: blob.size, count: included.length };
    addLog(i18n.t('main.log.downloadReady', { count: included.length, failed: results.length - included.length }));
    setDownloadDialog(cur => ({ ...cur, phase: 'ready', results, zip, saved: false }));
  };

  const saveZip = () => {
    const z = downloadDialog?.zip;
    if (!z) return;
    downloadBlob(z.blob, z.name);
    setDownloadDialog(cur => ({ ...cur, saved: true }));
  };

  // ─── 예외 처리 (오탐·허용, 결정 17) ───
  const exceptionTargetLabel = (row) => (row._text ? i18n.t('exception.textTarget', { issue: row.issueKey }) : row.fileName);
  const openExceptionDialog = (row) => {
    const cur = row.scanResult?.status === 'excepted' ? row.scanResult.exception : null;
    setExceptionDialog({ row, current: cur, type: cur?.type || 'false_positive', reason: cur?.reason || '', phase: 'edit', error: null });
  };
  // 서버가 돌려준 예외를 목록 상태에 반영 (파일: scanResult, 본문: text)
  const applyExceptionResult = (row, exception) => {
    if (row._text) setIssueRows(prev => prev.map(x => (x.id === row.issueId ? { ...x, text: withException(x.text, exception) } : x)));
    else setAttachments(prev => prev.map(a => (a.id === row.id ? { ...a, scanResult: withException(a.scanResult, exception) } : a)));
  };
  const submitException = async (clear = false) => {
    const d = exceptionDialog;
    if (!d) return;
    const { row } = d;
    if (!clear) {
      const code = reasonError(d.reason);
      if (code) { setExceptionDialog({ ...d, error: describeError(code) }); return; }
    }
    setExceptionDialog({ ...d, phase: 'saving', error: null });
    const target = row._text ? { target: 'text', issueId: row.issueId } : { target: 'attachment', issueId: row.issueId || row.issueKey, attachmentId: row.id };
    try {
      const res = await invoke(clear ? 'clearException' : 'setException', clear ? target : { ...target, type: d.type, reason: d.reason });
      if (!res?.ok) {
        setExceptionDialog({ ...d, phase: 'edit', error: describeError(res?.code || 'exception_failed') });
        addLog(i18n.t('exception.logFailed', { target: exceptionTargetLabel(row), reason: describeError(res?.code || 'exception_failed') }), true);
        return;
      }
      applyExceptionResult(row, res.exception || null);
      addLog(clear
        ? i18n.t('exception.logCleared', { target: exceptionTargetLabel(row) })
        : i18n.t('exception.logSet', { target: exceptionTargetLabel(row), type: exceptionTypeLabel(d.type) }));
      setExceptionDialog(null);
    } catch (err) {
      setExceptionDialog({ ...d, phase: 'edit', error: err?.message || String(err) });
    }
  };

  // AG Grid cell renderer는 stale closure가 생기므로 ref를 통해 항상 최신 scanFile 호출
  useEffect(() => { scanFileRef.current = scanFile; }, [scanFile]);

  // ─── 표 데이터 만들기 ───
  // 지원 형식이 아니면서 미검사인 파일은 '지원 안 함'으로 표시 (스캔 버튼 없음)
  // 이슈마다 '이슈 본문' 행을 첫 줄로 넣는다 (첨부파일이 없는 이슈도 본문 탐지가 있으면 보인다)
  const normalized = (() => {
    const supported = new Set(supportedExts);
    const files = attachments.map(a => {
      const unsupported = a.scanResult?.status === 'unscanned' && supported.size > 0 && !supported.has(extOf(a.fileName));
      return unsupported ? { ...a, scanResult: { status: 'unsupported' } } : a;
    });
    // 이슈 패널은 본문을 위의 IssueTextCard로 보여주므로 표에는 첨부파일만 넣는다
    const textRows = (isPanel ? [] : issueRows).map(x => ({
      id: `t:${x.id}`, _text: true, issueId: x.id, issueKey: x.key, issueSummary: x.summary,
      fileName: i18n.t('main.text.row'), isScanning: x.isScanning, scanResult: textScanResult(x.text),
    }));
    // 스캔 대상 규칙: 본문 대상이 모두 꺼지면 본문 행을 빼고, 첨부파일 대상이 꺼지면 파일 행을 'off'로 (결정 15)
    const applied = applyTargets(files, textRows, targetSettings);
    // 예외(오탐·허용): '예외' 상태로 흐리게, 집계 카드·필터에서는 따로 센다 (결정 17)
    return mergeTextRows(applyExceptions(applied.files), applyExceptions(applied.textRows));
  })();

  const matchesFilter = (a) => {
    const st = a.scanResult?.status;
    if (!statusFilter) return true;
    if (statusFilter === 'problem') return st === 'error' || st === 'unscannable';
    return st === statusFilter;
  };
  const q = quickText.trim().toLowerCase();
  const matchesText = (a) => !q || [a.fileName, a.issueKey, a.issueSummary].some(v => String(v || '').toLowerCase().includes(q));
  const visible = normalized.filter(a => matchesFilter(a) && matchesText(a));

  // 요약 통계
  const countOf = (...sts) => normalized.filter(a => sts.includes(a.scanResult?.status)).length;
  const summary = {
    total: normalized.length,
    findings: countOf('findings'),
    clean: countOf('clean'),
    unscanned: countOf('unscanned'),
    problem: countOf('error', 'unscannable'),
    unsupported: countOf('unsupported'),
    off: countOf('off'),
    excepted: countOf('excepted'),
  };

  // 그룹 헤더 행 + 항목 행 (AG Grid Community에는 행 그룹이 없어 직접 만든다)
  const groups = (() => {
    if (groupBy === 'none') return [];
    const map = new Map();
    for (const a of visible) {
      const st = a.scanResult?.status;
      const key = groupBy === 'issue' ? a.issueKey : (st === 'error' || st === 'unscannable' ? 'problem' : st);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(a);
    }
    let list = [...map.entries()].map(([key, items]) => ({ key, items }));
    if (groupBy === 'status') list.sort((x, y) => (GROUP_STATUS_ORDER[x.key] ?? 9) - (GROUP_STATUS_ORDER[y.key] ?? 9));
    return list;
  })();

  const gridRows = groupBy === 'none'
    ? visible.map(a => ({ ...a, _kind: 'item', _depth: 0 }))
    : groups.flatMap(g => {
        const stat = (s) => g.items.filter(a => a.scanResult?.status === s).length;
        const header = {
          _kind: 'group', id: `g:${g.key}`, groupKey: g.key, count: g.items.length,
          issueKey: groupBy === 'issue' ? g.key : null,
          issueSummary: groupBy === 'issue' ? g.items[0]?.issueSummary : null,
          findings: stat('findings'), unscanned: stat('unscanned'),
        };
        if (collapsed.has(g.key)) return [header];
        return [header, ...g.items.map((a, i) => ({ ...a, _kind: 'item', _depth: 1, _last: i === g.items.length - 1 }))];
      });

  const allCollapsed = groups.length > 0 && groups.every(g => collapsed.has(g.key));
  const toggleGroup = (key) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const toggleAll = () => setCollapsed(allCollapsed ? new Set() : new Set(groups.map(g => g.key)));

  const canScan = (a) => a && a._kind === 'item' && !a.isScanning && !a.isDeleting && !a.targetOff && !['unsupported', 'off'].includes(a.scanResult?.status);
  const deleteRows = (rows) => rows.filter(a => !a._text);
  // 선택(체크박스)은 스캔·삭제 공용: 지원 안 하는 형식도 삭제할 수 있도록 고를 수 있다
  const canSelect = (a) => a && a._kind === 'item' && !a.isScanning && !a.isDeleting;
  const selectedRows = normalized.filter(a => selectedIds.includes(a.id));
  const scanTargets = selectedRows.filter(a => canScan({ ...a, _kind: 'item' }));
  const selectedFiles = deleteRows(selectedRows);
  const downloadFiles = selectDownloadable(selectedRows); // 본문 행·검사 중 행 제외 (결정 35)

  // 선택한 이슈 본문 스캔: 10개씩 리졸버 호출 (서버가 동시 2개씩)
  const scanTextBulk = async (rows) => {
    for (let i = 0; i < rows.length; i += TEXT_CHUNK) {
      const chunk = rows.slice(i, i + TEXT_CHUNK);
      chunk.forEach(r => setIssueScanning(r.issueId, true));
      try {
        const res = await invoke('scanIssuesText', { issueIds: chunk.map(r => r.issueId) });
        if (res?.code === 'target_off') {
          const msg = i18n.t('main.log.targetOff', { file: chunk.map(r => r.issueKey).join(', ') });
          addLog(msg, true);
          setNotice({ text: msg, isError: true });
        }
        const byId = new Map((res?.results || []).map(r => [String(r.issueId), r]));
        setIssueRows(prev => prev.map(x => {
          if (!chunk.some(r => r.issueId === x.id)) return x;
          const r = byId.get(x.id) || byId.get(x.key);
          if (r?.ok) detailCacheRef.current.delete(`t:${x.id}`);
          return { ...x, isScanning: false, text: r?.ok ? r.text : (r ? { status: 'error', error: r.code } : x.text) };
        }));
        for (const r of res?.results || []) {
          const name = i18n.t('main.text.logName', { issue: r.issueKey || r.issueId });
          addLog(r.ok
            ? i18n.t('main.log.scanResult', { file: name, status: statusLabel(r.text?.status), count: r.text?.total ?? 0 })
            : i18n.t('main.log.scanResultError', { file: name, status: statusLabel('error'), error: describeError(r.code) }), !r.ok);
        }
      } catch (err) {
        const msg = i18n.t('main.log.exception', { message: err?.message || String(err) });
        addLog(msg, true);
        setNotice({ text: msg, isError: true });
        chunk.forEach(r => setIssueScanning(r.issueId, false));
      }
    }
  };

  // 선택한 파일·이슈 본문 스캔 (파일은 동시에 2개씩)
  const scanSelected = async () => {
    const targets = scanTargets;
    if (!targets.length) return;
    setBulkRunning(true);
    addLog(i18n.t('main.log.bulkStart', { count: targets.length }));
    const queue = targets.filter(a => !a._text);
    const worker = async () => { while (queue.length) { const a = queue.shift(); await scanFileRef.current?.(a, 'bulk'); } };
    await Promise.all([worker(), worker(), scanTextBulk(targets.filter(a => a._text))]);
    setBulkRunning(false);
    gridRef.current?.api?.deselectAll();
    addLog(i18n.t('main.log.bulkDone'));
  };

  // ─── 셀 렌더러 ───
  const Center = ({ children, className = '' }) => <div className={`cell-center ${className}`}>{children}</div>;

  const IssueCell = ({ data: a }) => (
    <Center>
      <a href="#" className="issue-key" onClick={(e) => { e.preventDefault(); e.stopPropagation(); openIssueModal(a.issueKey); }}>{a.issueKey}</a>
      <span className="issue-summary-inline" title={a.issueSummary}>{a.issueSummary}</span>
    </Center>
  );

  const FileCell = ({ data: a }) => {
    if (a._text) {
      const line = textSourceLine(a.scanResult, (k) => t(`main.text.source.${k}`), { off: tv.off, offLabel: (text) => t('main.targets.offPart', { text }) });
      return (
        <Center className="cell-file">
          {a._depth > 0 && <span className={`tree ${a._last ? 'tree-last' : ''}`} />}
          <span className="file-ext ext-text">{t('main.text.badge')}</span>
          <span className="file-name" title={t('main.text.rowTitle')}>{a.fileName}</span>
          {line && <span className="text-sources" title={line}>{line}</span>}
        </Center>
      );
    }
    return (
      <Center className="cell-file">
        {a._depth > 0 && <span className={`tree ${a._last ? 'tree-last' : ''}`} />}
        <span className={`file-ext ext-${fileKind(a.fileName)}`}>{extOf(a.fileName).slice(1).toUpperCase() || '?'}</span>
        <span className="file-name" title={a.fileName}>{a.fileName}</span>
      </Center>
    );
  };

  const ResultCell = ({ data: a }) => {
    const r = a.scanResult || {};
    if (a.isScanning) return <Center><span className="lozenge lz-blue"><span className="spinner" /> {t('status.scanning')}</span></Center>;
    if (r.status === 'excepted') {
      // 예외: 유형을 보여주고 마지막 결과는 흐리게 (집계·상태 카드에는 넣지 않음)
      const last = r.last || {};
      const lastText = last.status === 'findings' ? t('status.findingsCount', { count: last.totalFindings || 0 }) : statusLabel(last.status || 'unscanned');
      const title = t('exception.cellTitle', { type: exceptionTypeLabel(r.exception?.type), reason: r.exception?.reason || '' });
      return (
        <Center className="cell-result">
          <span className="lozenge lz-off" title={title}>{t('status.exceptedType', { type: exceptionTypeLabel(r.exception?.type) })}</span>
          <span className="cell-sub cell-off" title={title}>{t('status.last', { status: lastText })}</span>
        </Center>
      );
    }
    if (r.status === 'off') {
      // 끈 대상: 마지막 결과를 흐리게 보여준다 (집계·상태 카드에는 넣지 않음)
      const last = r.last || {};
      const lastText = last.status === 'findings' ? t('status.findingsCount', { count: last.totalFindings || 0 }) : statusLabel(last.status || 'unscanned');
      return (
        <Center className="cell-result">
          <span className="lozenge lz-off" title={t('main.targets.attachmentsOffTitle')}>{statusLabel('off')}</span>
          <span className="cell-sub cell-off" title={t('main.targets.attachmentsOffTitle')}>{t('status.last', { status: lastText })}</span>
        </Center>
      );
    }
    const meta = STATUS_META[r.status] || STATUS_META.unscanned;
    const title = r.status === 'error' || r.status === 'unscannable' ? describeError(r.error) : (r.warning ? describeWarning(r.warning) : '');
    const pats = Object.entries(r.byPattern || {})
      .map(([id, p]) => ({ id, name: patternLabel(id, p.name), count: p.count }))
      .sort((x, y) => y.count - x.count);
    const short = r.status === 'unscannable' ? shortError(r.error) : null;
    return (
      <Center className="cell-result">
        <span className={`lozenge lz-${meta.tone}`} title={title}>
          {r.status === 'findings' ? t('status.findingsCount', { count: r.totalFindings })
            : short ? t('status.unscannableShort', { reason: short })
            : statusLabel(r.status || 'unscanned')}
        </span>
        {r.warning && <span className="lozenge lz-yellow" title={describeWarning(r.warning)}>{t('status.partial')}</span>}
        {isStaleResult(r, policyState) && <span className="lozenge lz-yellow lz-stale" title={t('status.staleTitle')}>{t('status.stale')}</span>}
        {pats.length > 0 && <span className="chip chip-pattern" title={t('main.patternCount', { name: pats[0].name, count: pats[0].count })}>{pats[0].name.replace(/\s*\(.*\)\s*$/, '')} {pats[0].count}</span>}
        {pats.length > 1 && <span className="chip chip-neutral" title={pats.slice(1).map(p => t('main.patternCount', { name: p.name, count: p.count })).join('\n')}>+{pats.length - 1}</span>}
        <DiffChip result={r} fileName={a.fileName} />
      </Center>
    );
  };

  // 같은 이름 재업로드: 직전 파일 대비 유형별 증감 (결정 19). 직전 파일이 없으면 아무것도 그리지 않는다.
  const DiffChip = ({ result, fileName }) => {
    const v = diffView(result?.diff, patternLabel);
    if (!v) return null;
    const title = v.unchanged
      ? t('diff.titleUnchanged', { file: fileName })
      : t('diff.title', { file: fileName, list: v.parts.join(', ') });
    return (
      <span className={`chip chip-diff ${v.unchanged ? 'chip-diff-same' : v.plus ? 'chip-diff-up' : 'chip-diff-down'}`} title={title} aria-label={title}>
        {v.unchanged ? t('diff.unchanged') : t('diff.badge', { change: diffShort(v) })}
      </span>
    );
  };

  const UploadCell = ({ data: a }) => (a._text ? (
    <Center className="cell-upload-inline">
      <span className="cell-sub">{a.scanResult?.scannedAt ? t('main.text.scannedAt', { at: formatDate(a.scanResult.scannedAt) }) : ''}</span>
    </Center>
  ) : (
    <Center className="cell-upload-inline">
      <span className="upload-author">{a.author}</span>
      <span className="cell-sub">{formatDate(a.created)}</span>
    </Center>
  ));

  // 예외 버튼: 탐지가 있는 행(또는 이미 예외인 행)에만
  const ExceptionButton = ({ row }) => (canMarkException(row) ? (
    <button type="button" className={`icon-btn ${row.excepted ? 'icon-btn-on' : ''}`} title={t('exception.buttonTitle')}
      aria-label={t('exception.buttonFile', { file: row._text ? t('exception.textTarget', { issue: row.issueKey }) : row.fileName })}
      onClick={(e) => { e.stopPropagation(); openExceptionDialog(row); }}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l5.2 2v4.1c0 3-2.2 5.3-5.2 6.3-3-1-5.2-3.3-5.2-6.3V3.8z M5.6 8.2l1.7 1.7 3.2-3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  ) : null);

  const TextActionCell = ({ data: a }) => {
    const st = effectiveResult(a).status;
    let main = null;
    if (a.isScanning) main = null;
    else if (st === 'unscanned') main = <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); scanTextRef.current?.(a); }}>{t('main.action.scan')}</button>;
    else if (st === 'error') main = <button className="btn btn-subtle btn-sm" title={describeError(a.scanResult?.error)} onClick={(e) => { e.stopPropagation(); scanTextRef.current?.(a, 'retry'); }}>{t('main.action.retry')}</button>;
    else if (st === 'findings') main = <button className="btn btn-subtle btn-sm" onClick={(e) => { e.stopPropagation(); openDetail(a); }}>{t('main.action.detail')}</button>;
    else main = <button className="btn btn-subtle btn-sm" onClick={(e) => { e.stopPropagation(); scanTextRef.current?.(a); }}>{t('main.text.rescan')}</button>;
    return (
      <Center className="cell-actions">
        <span className="action-main">{main}</span>
        <ExceptionButton row={a} />
        <button type="button" className="icon-btn" title={t('main.text.openIssue')} aria-label={t('main.text.openIssueKey', { issue: a.issueKey })}
          onClick={(e) => { e.stopPropagation(); openIssueModal(a.issueKey); }}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </Center>
    );
  };

  const ActionCell = ({ data: a }) => {
    if (a._text) return <TextActionCell data={a} />;
    if (a.isDeleting) return <Center className="cell-actions"><span className="spinner" title={t('main.delete.running')} /></Center>;
    const st = effectiveResult(a).status;
    let main = null;
    if (a.isScanning || a.targetOff) main = null; // 끈 대상: 스캔·재시도·상세(다시 스캔) 없음. 다운로드·삭제는 그대로
    else if (st === 'unscanned') main = <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); scanFileRef.current?.(a); }}>{t('main.action.scan')}</button>;
    else if (st === 'error' || st === 'unscannable') main = <button className="btn btn-subtle btn-sm" title={describeError(a.scanResult?.error)} onClick={(e) => { e.stopPropagation(); scanFileRef.current?.({ ...a, scanResult: { status: 'unscanned' } }, 'retry'); }}>{t('main.action.retry')}</button>;
    else if (st === 'findings') main = <button className="btn btn-subtle btn-sm" onClick={(e) => { e.stopPropagation(); openDetail(a); }}>{t('main.action.detail')}</button>;
    return (
      <Center className="cell-actions">
        <span className="action-main">{main}</span>
        <ExceptionButton row={a} />
        <button type="button" className="icon-btn" disabled={!canFileActions} title={fileActionDeniedTitle || t('main.action.download')} aria-label={t('main.action.downloadFile', { file: a.fileName })}
          onClick={(e) => { e.stopPropagation(); downloadFile(a); }}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8M4.5 6.5L8 10l3.5-3.5M2.5 13.5h11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <button type="button" className="icon-btn icon-btn-danger" disabled={a.isScanning || !canFileActions} title={fileActionDeniedTitle || t('main.action.delete')} aria-label={t('main.action.deleteFile', { file: a.fileName })}
          onClick={(e) => { e.stopPropagation(); askDeleteRef.current?.([a]); }}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </Center>
    );
  };

  const GroupRow = ({ data: g }) => {
    const isCollapsed = collapsed.has(g.groupKey);
    const tone = groupBy === 'issue' ? 'orange' : (STATUS_META[g.groupKey === 'problem' ? 'error' : g.groupKey]?.tone || 'grey');
    return (
      <div className={`group-row gtone-${tone}`}>
        <button className="group-toggle" onClick={() => toggleGroup(g.groupKey)} aria-label={isCollapsed ? t('main.expand') : t('main.collapse')}>
          <svg width="12" height="12" viewBox="0 0 16 16" className={isCollapsed ? 'chev collapsed' : 'chev'}><path d="M3.5 6l4.5 4.5L12.5 6" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {groupBy === 'issue' ? (
          <>
            <a href="#" className="group-title issue-key" onClick={(e) => { e.preventDefault(); openIssueModal(g.issueKey); }}>{g.issueKey}</a>
            <span className="count-pill">{g.count}</span>
            {g.issueSummary && <span className="group-sub" title={g.issueSummary}>{g.issueSummary}</span>}
            {g.findings > 0 && <span className="lozenge lz-red">{t('status.findingsCount', { count: g.findings })}</span>}
            {g.unscanned > 0 && <span className="lozenge lz-grey">{t('status.unscannedCount', { count: g.unscanned })}</span>}
          </>
        ) : (
          <>
            <span className={`lozenge lz-${tone}`}>{statusLabel(g.groupKey)}</span>
            <span className="count-pill">{g.count}</span>
          </>
        )}
      </div>
    );
  };

  // ─── 열 정의 ───
  const grouped = groupBy !== 'none';
  const issueCol = { headerName: t('main.col.issue'), field: 'issueKey', width: 220, pinned: 'left', lockPosition: 'left', cellRenderer: IssueCell };
  const columnDefs = [
    ...(groupBy === 'issue' || isPanel ? [] : [issueCol]),
    { headerName: t('main.col.file'), field: 'fileName', flex: 2, minWidth: 240, cellRenderer: FileCell },
    {
      headerName: t('main.col.result'), field: 'scanResult', flex: 1.6, minWidth: 210, cellRenderer: ResultCell,
      comparator: (x, y) => statusOrder(x?.status) - statusOrder(y?.status),
      valueFormatter: (p) => p.value?.status || '',
    },
    { headerName: t('main.col.size'), field: 'size', width: 92, type: 'rightAligned', valueFormatter: (p) => (p.data?._text ? '' : formatSize(p.value)), cellClass: 'cell-muted cell-num' },
    { headerName: t('main.col.upload'), field: 'created', width: 210, cellRenderer: UploadCell },
    { headerName: '', field: 'id', width: 190, sortable: false, resizable: false, pinned: 'right', cellRenderer: ActionCell },
  ];

  const defaultColDef = {
    sortable: !grouped, // 그룹 보기에서는 그룹 순서를 유지
    resizable: true,
    filter: false,
    suppressHeaderMenuButton: true,
  };

  const ROW_H = 44;
  const gridHeight = 42 + Math.min(Math.max(gridRows.length, 3), 12) * ROW_H + 2;

  return (
    <div className="app">
      {/* 페이지 제목은 Jira가 manifest title로 그려 주므로 앱에서는 그리지 않는다.
          프로젝트 선택·새로고침(왼쪽)과 설정(오른쪽)을 한 줄에 둔다. */}
      {isPanel && panelIssueId && !tv.textAllOff && <IssueTextCard issueId={panelIssueId} offSources={tv.off} />}
      <div className={`page-bar ${isPanel ? 'panel-bar' : ''}`}>
        {isPanel ? (
          <span className="panel-title">{t('main.panel.attachments')}</span>
        ) : (
        <>
        <ProjectPicker projects={projects} value={selectedProject} onChange={onProjectChange} />
        <div className="view-tabs" role="tablist" aria-label={t('main.viewTabs')}>
          {[['files', t('main.tabFiles')], ['audit', t('main.tabAudit')], ['report', t('main.tabReport')]].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              className={`view-tab ${activeTab === key ? 'active' : ''}`}
              onClick={() => { setActiveTab(key); saveTab(lastScopeRef.current, key); }}
            >{label}</button>
          ))}
        </div>
        </>
        )}
        <button
          type="button"
          className="sf-btn page-refresh"
          onClick={refreshProject}
          disabled={!selectedProject || (activeTab === 'files' && busy)}
          aria-busy={activeTab === 'files' && refreshing}
          title={isPanel ? t('main.panel.refreshTitle') : selectedProject ? t('main.refreshTitle') : t('main.refreshNoProject')}
        >
          {activeTab === 'files' && refreshing
            ? <span className="spinner" aria-hidden="true" />
            : <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>}
          {activeTab === 'files' && refreshing ? t('main.refreshing') : t('main.refresh')}
        </button>
        {!isPanel && settingsPath && (
          <button className="sf-btn page-settings" onClick={() => router.navigate(settingsPath)} title={t('main.settingsTitle')}>
            <svg width="14" height="14" viewBox="0 0 16 16"><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm6 2.5l-1.6-.5-.4-1 .8-1.5-1.3-1.3-1.5.8-1-.4L8.5 2h-1.9l-.5 1.6-1 .4-1.5-.8-1.3 1.3.8 1.5-.4 1L1 8v1.9l1.6.5.4 1-.8 1.5 1.3 1.3 1.5-.8 1 .4.5 1.6h1.9l.5-1.6 1-.4 1.5.8 1.3-1.3-.8-1.5.4-1L15 9.9V8z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" /></svg>
            {t('common.settings')}
          </button>
        )}
      </div>

      {tv.allOff && (
        <div className="targets-banner" role="status">
          <span>{t('main.targets.allOff')}</span>
          {settingsPath
            ? <button type="button" className="btn-link" onClick={() => router.navigate(settingsPath)}>{t('main.targets.openSettings')}</button>
            : <span>{t('main.targets.askAdmin')}</span>}
        </div>
      )}

      {notice && (
        <div className={notice.isError ? 'error-msg notice-line' : 'notice notice-line'} role={notice.isError ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button type="button" className="btn-link" onClick={() => setNotice(null)}>{t('common.close')}</button>
        </div>
      )}

      {activeTab === 'report' ? (
        <Report projectKey={selectedProject} onOpenIssue={openIssueModal} onOpenProject={onProjectChange} />
      ) : activeTab === 'audit' ? (
        <AuditLog projectKey={selectedProject} refreshToken={auditRefresh} onOpenIssue={openIssueModal} />
      ) : (
      <>
      {error && (
        <div className="error-msg" role="alert">
          {t('main.errorPrefix', { message: error })}
          {loadFailed && selectedProject && (
            <button type="button" className="btn-link error-retry" onClick={refreshProject} disabled={busy}>{t('main.action.retry')}</button>
          )}
        </div>
      )}

      {normalized.length > 0 && (
        <div className="summary">
          {[
            ['', t('main.summary.total'), summary.total, ''],
            ['findings', statusLabel('findings'), summary.findings, 'danger'],
            ['clean', statusLabel('clean'), summary.clean, 'safe'],
            ['unscanned', statusLabel('unscanned'), summary.unscanned, ''],
            ['problem', statusLabel('problem'), summary.problem, 'warn'],
            ['unsupported', statusLabel('unsupported'), summary.unsupported, 'muted'],
            ...(summary.excepted > 0 ? [['excepted', statusLabel('excepted'), summary.excepted, 'muted']] : []),
            ...(summary.off > 0 ? [['off', statusLabel('off'), summary.off, 'muted']] : []),
          ].map(([key, label, num, tone]) => (
            <button
              key={key || 'all'}
              className={`summary-card ${statusFilter === key ? 'active' : ''}`}
              onClick={() => setStatusFilter(statusFilter === key ? '' : key)}
              title={key ? t('main.summary.showOnly', { label }) : t('main.summary.showAll')}
            >
              <div className={`num ${tone}`}>{num}</div>
              <div className="label">{label}</div>
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="loading">{t('common.loading')}</div>
      ) : !selectedProject ? (
        isPanel ? <div className="empty">{t('main.panel.noIssue')}</div> : (
          // 시작 안내 카드: 프로젝트를 고르기 전 첫 화면 (스캔 전에는 위험을 알 수 없으므로 요약 대신 할 일을 보여 준다)
          <section className="start-guide" aria-labelledby="start-guide-title">
            <h2 id="start-guide-title">{t('main.start.title')}</h2>
            <p className="start-guide-lead">{t('main.pickProject')}</p>
            <ol className="start-steps">
              <li className="start-step">
                <span className="start-num">1</span>
                <div>
                  <div className="start-step-title">{t('main.start.pick.title')}</div>
                  <div className="start-step-body">{t('main.start.pick.body')}</div>
                </div>
              </li>
              <li className="start-step">
                <span className="start-num">2</span>
                <div>
                  <div className="start-step-title">{t('main.start.policy.title')}</div>
                  <div className="start-step-body">{t('main.start.policy.body')}</div>
                  {settingsPath
                    ? <button type="button" className="btn-link start-link" onClick={() => router.navigate(settingsPath)}>{t('main.start.openSettings')}</button>
                    : <div className="start-step-note">{t('main.start.askAdmin')}</div>}
                </div>
              </li>
              {/* 3단계: 데모 데이터는 development 전용(결정 44). 그 밖에서는 샘플 파일을 첨부해 보라고 안내한다. */}
              <li className="start-step">
                <span className="start-num">3</span>
                {devMode ? (
                  <div>
                    <div className="start-step-title">{t('main.start.demo.title')}</div>
                    <div className="start-step-body">{t('main.start.demo.body')}</div>
                    {settingsPath
                      ? <button type="button" className="btn-link start-link" onClick={() => router.navigate(settingsPath)}>{t('main.start.openSettings')}</button>
                      : <div className="start-step-note">{t('main.start.askAdmin')}</div>}
                  </div>
                ) : (
                  <div>
                    <div className="start-step-title">{t('main.start.file.title')}</div>
                    <div className="start-step-body">{t('main.start.file.body')}</div>
                  </div>
                )}
              </li>
            </ol>
            <p className="start-guide-note">{t('main.start.note')}</p>
          </section>
        )
      ) : normalized.length === 0 ? (
        <div className="empty">{isPanel ? t('main.panel.noAttachments') : t('main.noAttachments')}</div>
      ) : (
        <>
        <div className="tbar">
          {!isPanel && (
          <label className={`tbar-btn ${grouped ? 'tbar-on' : ''}`} title={t('main.groupTitle')}>
            <svg width="14" height="14" viewBox="0 0 16 16"><path d="M2 3h5M2 8h5M9 8h5M9 13h5M4.5 3v10M4.5 8h4.5M4.5 13h4.5" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
            {t('main.group')}
            <select value={groupBy} onChange={e => { setGroupBy(e.target.value); setCollapsed(new Set()); }}>
              <option value="issue">{t('main.groupIssue')}</option>
              <option value="status">{t('main.groupStatus')}</option>
              <option value="none">{t('main.groupNone')}</option>
            </select>
          </label>
          )}
          {grouped && (
            <button className="tbar-btn" onClick={toggleAll}>{allCollapsed ? t('main.expandAll') : t('main.collapseAll')}</button>
          )}
          {statusFilter && (
            <button className="tbar-btn tbar-on" onClick={() => setStatusFilter('')}>{t('main.filter', { label: statusLabel(statusFilter) })} ✕</button>
          )}
          <button className="tbar-btn tbar-primary" disabled={!scanTargets.length || bulkRunning} onClick={scanSelected}>
            {bulkRunning ? t('main.scanningBulk') : scanTargets.length ? t('main.scanSelectedCount', { count: scanTargets.length }) : t('main.scanSelected')}
          </button>
          <button className="tbar-btn tbar-danger" disabled={!canFileActions || !selectedFiles.length || bulkRunning || !!deleteDialog} onClick={() => askDelete(selectedFiles)} title={fileActionDeniedTitle || undefined}>
            {selectedFiles.length ? t('main.deleteSelectedCount', { count: selectedFiles.length }) : t('main.deleteSelected')}
          </button>
          {!isPanel && (
            <button className="tbar-btn" disabled={!canFileActions || !downloadFiles.length || bulkRunning || !!deleteDialog || !!downloadDialog} onClick={() => askDownload(selectedRows)} title={fileActionDeniedTitle || t('main.download.buttonTitle')}>
              {downloadFiles.length ? t('main.downloadSelectedCount', { count: downloadFiles.length }) : t('main.downloadSelected')}
            </button>
          )}
          {!isPanel && canBackfill && !tv.textAllOff && (
            <button className="tbar-btn" disabled={backfillRunning} onClick={runBackfill} title={t('main.text.backfillTitle')}>
              {backfillRunning ? t('main.text.backfillRunning') : t('main.text.backfill')}
            </button>
          )}
          <span className="tbar-count">
            {visible.length !== normalized.length
              ? t('main.fileCountOfTotal', { count: visible.length, total: normalized.length })
              : t('main.fileCount', { count: visible.length })}
            {truncated && t('main.truncated')}
          </span>
          <input className="grid-search" type="search" placeholder={t('main.search')} value={quickText} onChange={e => setQuickText(e.target.value)} />
        </div>
        {gridRows.length === 0 ? (
          <div className="empty">{t('main.noMatch')}</div>
        ) : (
        <div className="ag-theme-quartz pii-grid" style={{ width: '100%', height: gridHeight }}>
          <AgGridReact
            ref={gridRef}
            theme="legacy"
            rowData={gridRows}
            columnDefs={columnDefs}
            defaultColDef={defaultColDef}
            rowHeight={ROW_H}
            headerHeight={42}
            suppressCellFocus={true}
            getRowId={params => params.data.id}
            isFullWidthRow={params => params.rowNode.data?._kind === 'group'}
            fullWidthCellRenderer={GroupRow}
            rowSelection={{
              mode: 'multiRow',
              checkboxes: true,
              headerCheckbox: true,
              enableClickSelection: false,
              isRowSelectable: node => canSelect(node.data),
            }}
            selectionColumnDef={{ pinned: 'left', width: 44, maxWidth: 44, resizable: false, suppressHeaderMenuButton: true, lockPosition: 'left' }}
            onSelectionChanged={e => setSelectedIds(e.api.getSelectedRows().map(r => r.id))}
            getRowClass={params => [
              params.data?._kind === 'item' && params.data._depth > 0 ? 'row-child' : '',
              params.data?.targetOff || params.data?.excepted ? 'row-target-off' : '',
            ].filter(Boolean).join(' ')}
          />
        </div>
        )}
        </>
      )}
      </>
      )}

      {/* build 번호와 스캔 이벤트 로그 패널은 Forge development 환경에서만 (결정 32) */}
      {devMode && <div className="build-id">build {process.env.REACT_APP_BUILD_ID || 'dev'}</div>}

      {/* 스캔 이벤트 로그 패널 (브라우저 콘솔 없이도 디버깅 가능) */}
      {devMode && scanLog.length > 0 && (
        <div style={{ marginTop: 16, padding: '8px 12px', background: '#F4F5F7', borderRadius: 4, fontSize: 12, fontFamily: 'monospace' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
            <strong>{t('main.log.title')}</strong>
            <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6B778C' }} onClick={() => setScanLog([])}>{t('main.log.clear')}</button>
          </div>
          {scanLog.map((line, i) => <div key={i} style={{ color: line.isError ? '#DE350B' : '#172B4D' }}>{line.text}</div>)}
        </div>
      )}

      {deleteDialog && (() => {
        const { targets, phase, results } = deleteDialog;
        const issues = [...new Set(targets.map(a => a.issueKey))];
        const piiFiles = targets.filter(a => a.scanResult?.status === 'findings');
        const piiTotal = piiFiles.reduce((n, a) => n + (a.scanResult?.totalFindings || 0), 0);
        const resultOf = new Map((results || []).map(r => [r.att.id, r]));
        const close = () => { if (phase !== 'running') setDeleteDialog(null); };
        return (
          <div className="detail-modal" onClick={e => { if (e.target === e.currentTarget) close(); }}>
            <div className="detail-content confirm-content" role="alertdialog" aria-modal="true" aria-labelledby="delete-title">
              <h2 id="delete-title">
                {phase === 'done' ? t('main.delete.doneTitle') : t('main.delete.title', { count: targets.length })}
              </h2>
              {phase !== 'done' && (
                <div className="confirm-warning" role="alert">
                  <strong>{t('main.delete.irreversible')}</strong>
                  <span>{t('main.delete.explain', { count: targets.length, issues: issues.length })}</span>
                </div>
              )}
              {phase !== 'done' && piiFiles.length > 0 && (
                <p className="confirm-pii">{t('main.delete.piiSummary', { count: piiFiles.length, findings: piiTotal })}</p>
              )}
              {phase === 'done' && (
                <p className="confirm-pii">{t('main.delete.doneSummary', { ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length })}</p>
              )}
              <table className="detail-table confirm-table">
                <thead><tr><th>{t('main.col.file')}</th><th>{t('main.col.issue')}</th><th>{phase === 'done' ? t('main.delete.thResult') : t('main.delete.thPii')}</th></tr></thead>
                <tbody>
                  {targets.map(a => {
                    const pii = piiStatusOf(a);
                    const r = resultOf.get(a.id);
                    return (
                      <tr key={a.id}>
                        <td className="confirm-file" title={a.fileName}>{a.fileName}</td>
                        <td>{a.issueKey}</td>
                        <td>
                          {phase === 'done' && r
                            ? (r.ok
                                ? <span className={`lozenge ${r.warning ? 'lz-yellow' : 'lz-green'}`} title={r.warning ? describeError(r.warning) : ''}>{r.warning ? t('main.delete.resultWarn') : t('main.delete.resultOk')}</span>
                                : <span className="confirm-fail">{describeError(r.code)}</span>)
                            : <span className={`lozenge lz-${pii.tone}`}>{pii.text}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="confirm-actions">
                {phase === 'done' ? (
                  <button type="button" className="sf-btn" onClick={close}>{t('common.close')}</button>
                ) : (
                  <>
                    <button type="button" className="sf-btn" onClick={close} disabled={phase === 'running'}>{t('common.cancel')}</button>
                    <button type="button" className="sf-btn sf-btn-danger" onClick={runDelete} disabled={phase === 'running'} autoFocus={false}>
                      {phase === 'running' ? <><span className="spinner" aria-hidden="true" /> {t('main.delete.running')}</> : t('main.delete.confirm', { count: targets.length })}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {downloadDialog && (() => {
        const d = downloadDialog;
        const running = d.phase === 'running';
        const close = () => { if (!running) setDownloadDialog(null); };
        const resultOf = new Map((d.results || []).map(r => [r.att.id, r]));
        const failedCount = (d.results || []).filter(r => !r.ok).length;
        const rows = [...d.files, ...d.tooLarge];
        const limitMsg = d.check.reasons.map(r => t(`main.download.limit.${r}`, { files: BULK_LIMITS.maxFiles, total: formatSize(BULK_LIMITS.maxTotalBytes) })).join(' ');
        return (
          <div className="detail-modal" onClick={e => { if (e.target === e.currentTarget) close(); }}>
            <div className="detail-content confirm-content" role="dialog" aria-modal="true" aria-labelledby="download-title">
              <h2 id="download-title">
                {d.phase === 'ready' ? t('main.download.readyTitle') : d.phase === 'failed' ? t('main.download.failedTitle') : t('main.download.title', { count: d.files.length })}
              </h2>
              <div className="download-safety" role="note">
                <strong>{t('main.download.safetyTitle')}</strong>
                <span>{t('main.download.safety')}</span>
              </div>
              {d.phase === 'confirm' && (
                <p className="confirm-pii">{t('main.download.summary', { count: d.files.length, size: formatSize(d.check.totalBytes) })}</p>
              )}
              {d.phase === 'confirm' && d.tooLarge.length > 0 && (
                <p className="warn-msg">{t('main.download.tooLarge', { count: d.tooLarge.length, size: formatSize(BULK_LIMITS.maxFileBytes) })}</p>
              )}
              {d.phase === 'confirm' && !d.check.ok && <p className="error-msg" role="alert">{limitMsg}</p>}
              {running && (
                <div className="download-progress" aria-live="polite">
                  <progress max={d.files.length} value={d.done} />
                  <span>{t('main.download.progress', { done: d.done, total: d.files.length })}</span>
                </div>
              )}
              {d.phase === 'ready' && (
                <p className="confirm-pii">{t('main.download.readySummary', { count: d.zip.count, failed: failedCount, name: d.zip.name, size: formatSize(d.zip.size) })}</p>
              )}
              {d.phase === 'failed' && <p className="error-msg" role="alert">{describeError(d.error)}</p>}
              <table className="detail-table confirm-table">
                <thead><tr><th>{t('main.col.file')}</th><th>{t('main.col.issue')}</th><th>{d.phase === 'confirm' || running ? t('main.col.size') : t('main.download.thResult')}</th></tr></thead>
                <tbody>
                  {rows.map(a => {
                    const r = resultOf.get(a.id);
                    return (
                      <tr key={a.id}>
                        <td className="confirm-file" title={a.fileName}>{a.fileName}</td>
                        <td>{a.issueKey}</td>
                        <td>
                          {r
                            ? (r.ok ? <span className="lozenge lz-green">{t('main.download.resultOk')}</span> : <span className="confirm-fail">{describeError(r.code)}</span>)
                            : d.tooLarge.includes(a) ? <span className="confirm-fail">{describeError('file_too_large')}</span> : formatSize(Number(a.size) || 0)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="confirm-actions">
                {d.phase === 'confirm' && (
                  <>
                    <button type="button" className="sf-btn" onClick={close}>{t('common.cancel')}</button>
                    <button type="button" className="sf-btn sf-btn-primary" onClick={runDownload} disabled={!d.check.ok}>{t('main.download.start', { count: d.files.length })}</button>
                  </>
                )}
                {running && (
                  <button type="button" className="sf-btn" onClick={() => { downloadCancelRef.current = true; }}>{t('main.download.cancel')}</button>
                )}
                {d.phase === 'ready' && (
                  <>
                    <button type="button" className="sf-btn" onClick={close}>{t('common.close')}</button>
                    <button type="button" className="sf-btn sf-btn-primary" onClick={saveZip}>{d.saved ? t('main.download.saveAgain') : t('main.download.save')}</button>
                  </>
                )}
                {d.phase === 'failed' && <button type="button" className="sf-btn" onClick={close}>{t('common.close')}</button>}
              </div>
            </div>
          </div>
        );
      })()}

      {exceptionDialog && (() => {
        const d = exceptionDialog;
        const close = () => { if (d.phase !== 'saving') setExceptionDialog(null); };
        const saving = d.phase === 'saving';
        return (
          <div className="detail-modal" onClick={e => { if (e.target === e.currentTarget) close(); }}>
            <div className="detail-content confirm-content exception-content" role="dialog" aria-modal="true" aria-labelledby="exception-title">
              <h2 id="exception-title">{t('exception.title', { target: exceptionTargetLabel(d.row) })}</h2>
              <p className="exception-explain">{t('exception.explain')}</p>
              {d.current && (
                <p className="exception-current">
                  {t('exception.current', { type: exceptionTypeLabel(d.current.type), at: formatDate(d.current.at), count: d.current.total })}
                </p>
              )}
              <fieldset className="exception-types" disabled={saving}>
                <legend>{t('exception.typeLabel')}</legend>
                {EXCEPTION_TYPES.map(type => (
                  <label key={type} className="exception-type">
                    <input type="radio" name="exception-type" value={type} checked={d.type === type} onChange={() => setExceptionDialog({ ...d, type })} />
                    <span><strong>{exceptionTypeLabel(type)}</strong> — {t(`exception.typeHelp.${type}`)}</span>
                  </label>
                ))}
              </fieldset>
              <label className="exception-reason">
                <span>{t('exception.reasonLabel')}</span>
                <textarea value={d.reason} maxLength={MAX_REASON} rows={3} disabled={saving} placeholder={t('exception.reasonPlaceholder')}
                  onChange={e => setExceptionDialog({ ...d, reason: e.target.value, error: null })} />
                <span className="cell-sub">{d.reason.trim().length}/{MAX_REASON}</span>
              </label>
              <div className="confirm-warning" role="note"><span>{t('exception.reasonWarning')}</span></div>
              {d.error && <div className="error-msg" role="alert">{d.error}</div>}
              <div className="confirm-actions">
                <button type="button" className="sf-btn" onClick={close} disabled={saving}>{t('common.cancel')}</button>
                {d.current && (
                  <button type="button" className="sf-btn" onClick={() => submitException(true)} disabled={saving}>{t('exception.clear')}</button>
                )}
                <button type="button" className="sf-btn sf-btn-primary" onClick={() => submitException(false)} disabled={saving}>
                  {saving ? <><span className="spinner" aria-hidden="true" /> {t('exception.saving')}</> : d.current ? t('exception.update') : t('exception.save')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {detail && (
        <div className="detail-modal" onClick={e => { if (e.target === e.currentTarget) setDetail(null); }}>
          <div className="detail-content">
            <button className="close-btn" onClick={() => setDetail(null)}>&times;</button>
            <h2>{detail.att.fileName}</h2>
            <div className="detail-row"><span className="label">{t('main.detail.issue')}</span><span>{detail.att.issueKey}</span></div>
            {detail.att._text && <p className="text-history-note">{t('main.text.historyNote')}</p>}
            {detail.loading ? (
              <div className="loading">{t('main.detail.rescanning')}</div>
            ) : detail.data?.status === 'error' || detail.data?.status === 'unscannable' ? (
              <div className="error-msg">{t('main.detail.failed', { reason: describeError(detail.data.error) })}</div>
            ) : detail.data?.status === 'clean' ? (
              <div className="empty">{t('main.detail.noneNow')}</div>
            ) : (
              <>
                <div className="detail-row"><span className="label">{t('main.detail.scannedAt')}</span><span>{detail.data?.scannedAt || '-'}</span></div>
                {detail.data?.warning && (
                  <div className="detail-row"><span className="label">{t('main.detail.warning')}</span><span>{describeWarning(detail.data.warning)}</span></div>
                )}
                <div className="detail-row"><span className="label">{t('main.detail.total')}</span><span className="severity-high">{t('main.detail.totalCount', { count: detail.data?.totalFindings })}</span></div>
                <div className="detail-row">
                  <span className="label">{t('main.detail.severity')}</span>
                  <span>{t('main.detail.severityLine', { high: detail.data?.bySeverity?.high || 0, medium: detail.data?.bySeverity?.medium || 0, low: detail.data?.bySeverity?.low || 0 })}</span>
                </div>
                <h3 style={{ marginTop: 16, fontSize: 14 }}>{t('main.detail.itemsTitle')}</h3>
                <table className="detail-table">
                  <thead><tr>{detail.att._text && <th>{t('main.text.thSource')}</th>}<th>{t('main.detail.thType')}</th><th>{t('main.detail.thSeverity')}</th><th>{t('main.detail.thMasked')}</th></tr></thead>
                  <tbody>
                    {(detail.data?.findings || []).map((f, i) => (
                      <tr key={i}>
                        {detail.att._text && <td>{t(`main.text.source.${f.source === 'comment' ? 'comments' : f.source}`, { defaultValue: f.source })}</td>}
                        <td>{patternLabel(f.patternId, f.patternName)}</td>
                        <td className={`severity-${f.severity}`}>{t(`severity.${f.severity}`, { defaultValue: f.severity })}</td>
                        <td><code>{f.masked}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {detail.data?.truncated && (
                  <p style={{ fontSize: 12, color: '#6B778C' }}>{t('main.detail.truncated')}</p>
                )}
                <div className="detail-rovo">
                  <AskRovo prompt={detailPrompt(t, {
                    issueKey: detail.att.issueKey,
                    fileName: detail.att.fileName,
                    isText: !!detail.att._text,
                    findings: detail.data?.findings,
                    typeLabel: patternLabel,
                  })} />
                </div>
              </>
            )}
            <p style={{ marginTop: 12, fontSize: 12, color: '#6B778C' }}>
              {detail.fromCache
                ? <>{t('main.detail.fromCache', { at: detail.data?.scannedAt || '-' })}{' '}
                    <button className="btn-link" onClick={() => openDetail(detail.att, { force: true })}>{t('main.detail.rescan')}</button></>
                : t('main.detail.fresh')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
