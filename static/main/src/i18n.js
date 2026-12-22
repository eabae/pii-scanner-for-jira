import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import translationEN from './en.json';
import translationKO from './ko.json';

const resources = {
  en: {
    translation: translationEN,
  },
  ko: {
    translation: translationKO,
  },
};

export const SUPPORTED_LANGUAGES = ['en', 'ko'];

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    // lng를 고정하면 언어 감지가 꺼지므로 지정하지 않는다.
    // 실제 언어는 index.js에서 Jira 사용자 설정(view.getContext().locale)으로 정한다.
    fallbackLng: 'en', // 번역 파일에서 찾을 수 없는 경우 기본 언어
    supportedLngs: SUPPORTED_LANGUAGES,
    nonExplicitSupportedLngs: true, // ko-KR → ko
    detection: {
      // Jira 설정을 받기 전 첫 화면용: ?lng=ko → 브라우저 언어 순
      order: ['querystring', 'navigator'],
      caches: [], // Forge iframe에서는 저장하지 않는다
    },
    interpolation: {
      escapeValue: false,
    },
  });

/** Jira locale(예: ko-KR, en-US)을 앱 언어로 바꾼다. 지원하지 않는 언어는 영어. */
export function applyJiraLocale(locale) {
  const lang = String(locale || '').toLowerCase().split(/[-_]/)[0];
  return i18n.changeLanguage(SUPPORTED_LANGUAGES.includes(lang) ? lang : 'en');
}

export default i18n;
