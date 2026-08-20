import type {
  CreateInstallRequest,
  CreateInstallResponse,
} from '@qa-assistant/shared/share';

export type RegistrationIdentity = {
  clientRegistrationId: string;
  installId: string;
  installSecret: string;
  uninstallToken: string;
};

export type PendingShareInstall = RegistrationIdentity & {
  displayName: string;
  endpoint: string;
};

export type ShareInstall = CreateInstallResponse &
  RegistrationIdentity & {
    displayName: string;
    endpoint: string;
    uninstallWarning?: boolean;
  };

export function isRegisteredInstall(
  install: ShareInstall | undefined,
): install is ShareInstall {
  return Boolean(
    install?.installId &&
    install.installSecret &&
    install.uninstallToken &&
    install.clientRegistrationId &&
    install.displayName &&
    install.slotNo,
  );
}

export function buildInstallRequest(
  pending: PendingShareInstall,
  extensionId: string,
  installLabel?: string,
): CreateInstallRequest {
  return {
    clientRegistrationId: pending.clientRegistrationId,
    displayName: pending.displayName,
    extensionId,
    installId: pending.installId,
    installLabel,
    installSecret: pending.installSecret,
    uninstallToken: pending.uninstallToken,
  };
}

export function completeInstall(
  pending: PendingShareInstall,
  response: CreateInstallResponse,
): ShareInstall {
  return {
    ...pending,
    createdAt: response.createdAt,
    installId: response.installId,
    reportWebBaseUrl: response.reportWebBaseUrl,
    slotNo: response.slotNo,
  };
}

export function buildUninstallUrl(
  install: ShareInstall,
  fallbackReportWebUrl: string,
): string {
  const url = new URL('/uninstall', install.reportWebBaseUrl || fallbackReportWebUrl);
  const params = new URLSearchParams({
    apiEndpoint: install.endpoint,
    installId: install.installId,
    name: install.displayName,
    token: install.uninstallToken,
  });

  url.hash = params.toString();

  return url.toString();
}
