export type PopupStep = 'compose' | 'loading' | 'report';

type DeriveStepArgs = {
  isDrafting: boolean;
  showReport: boolean;
  hasReport: boolean;
};

export function deriveStep({
  isDrafting,
  showReport,
  hasReport,
}: DeriveStepArgs): PopupStep {
  if (isDrafting) return 'loading';

  if (showReport && hasReport) return 'report';

  return 'compose';
}
