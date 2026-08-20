import type { QaProjectEnvironment } from '@qa-assistant/shared/types';

export interface ProjectEnvironmentProfile {
  projectName: string;
  repository?: string | null;
  repositoryUrl?: string | null;
  environment: Extract<QaProjectEnvironment, 'production' | 'development'>;
  urls: string[];
}

/**
 * QA 대상 사이트를 프로젝트·환경으로 매핑한다.
 * 여기 등록되지 않은 URL은 프로젝트 미상으로 처리되며, 캡처 자체는 그대로 동작한다.
 */
export const PROJECT_ENVIRONMENT_PROFILES: ProjectEnvironmentProfile[] = [
  {
    projectName: 'storefront',
    environment: 'production',
    urls: ['https://example.com/'],
  },
  {
    projectName: 'storefront',
    environment: 'development',
    urls: ['https://dev.example.com/'],
  },
  {
    projectName: 'backoffice',
    environment: 'production',
    urls: ['https://admin.example.com/'],
  },
  {
    projectName: 'backoffice',
    environment: 'development',
    urls: ['https://dev-admin.example.com/'],
  },
];
