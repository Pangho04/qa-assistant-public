import type { QaProjectContext } from '@qa-assistant/shared/types';

import { cssAttributeValue } from '../../capture/lib/selector';
import { PROJECT_ENVIRONMENT_PROFILES } from '../config/profiles';
import {
  isLocalHostname,
  normalizedProjectEnvironment,
  urlPathMatches,
} from './hostname';

function metaContent(name: string): string | null {
  const selector = `meta[name="${cssAttributeValue(name)}"], meta[property="${cssAttributeValue(name)}"]`;
  const meta = document.querySelector<HTMLMetaElement>(selector);
  const content = meta?.content.trim();

  return content || null;
}

function localMetaProjectContext(): QaProjectContext | null {
  const projectName =
    metaContent('qa-project') ||
    metaContent('qa-project-name') ||
    metaContent('application-name');
  const repository = metaContent('qa-repo') || metaContent('qa-repository');
  const repositoryUrl = metaContent('qa-repo-url') || metaContent('qa-repository-url');
  const environment = metaContent('qa-env') || metaContent('qa-environment');
  const commit = metaContent('qa-commit') || metaContent('qa-sha');
  const branch = metaContent('qa-branch');
  const normalizedEnvironment = normalizedProjectEnvironment(environment);
  const hasQaMeta = Boolean(
    projectName || repository || repositoryUrl || environment || commit || branch,
  );

  if (!hasQaMeta) return null;

  return {
    projectName,
    repository,
    repositoryUrl,
    environment: normalizedEnvironment === 'unknown' ? 'local' : normalizedEnvironment,
    source: 'meta',
    matchedUrl: `${window.location.origin}${window.location.pathname}`,
    commit,
    branch,
    meta: {
      projectName,
      repository,
      repositoryUrl,
      environment,
      commit,
      branch,
    },
  };
}

function mappedProjectContext(): QaProjectContext | null {
  const currentUrl = new URL(window.location.href);
  const matches = PROJECT_ENVIRONMENT_PROFILES.flatMap((profile) =>
    profile.urls.map((urlPattern) => {
      const patternUrl = new URL(urlPattern);
      const matched =
        patternUrl.protocol === currentUrl.protocol &&
        patternUrl.hostname === currentUrl.hostname &&
        urlPathMatches(currentUrl.pathname, patternUrl.pathname);

      return {
        profile,
        urlPattern,
        matched,
        score: patternUrl.pathname.length,
      };
    }),
  )
    .filter((match) => match.matched)
    .sort((a, b) => b.score - a.score);
  const bestMatch = matches[0];

  if (!bestMatch) return null;

  return {
    projectName: bestMatch.profile.projectName,
    repository: bestMatch.profile.repository || null,
    repositoryUrl: bestMatch.profile.repositoryUrl || null,
    environment: bestMatch.profile.environment,
    source: 'urlMapping',
    matchedUrl: `${window.location.origin}${window.location.pathname}`,
    urlPattern: bestMatch.urlPattern,
  };
}

export function projectContextForPage(): QaProjectContext {
  const mappedContext = mappedProjectContext();

  if (mappedContext) return mappedContext;

  const metaContext = localMetaProjectContext();

  if (metaContext) return metaContext;

  if (isLocalHostname(window.location.hostname)) {
    return {
      projectName: 'local',
      repository: null,
      environment: 'local',
      source: 'localhost',
      matchedUrl: `${window.location.origin}${window.location.pathname}`,
    };
  }

  return {
    projectName: null,
    repository: null,
    environment: 'unknown',
    source: 'unknown',
    matchedUrl: `${window.location.origin}${window.location.pathname}`,
  };
}
