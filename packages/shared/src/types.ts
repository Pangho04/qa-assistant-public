export type UnknownRecord = Record<string, unknown>;

export type StyleSnapshot = Record<string, string | null | undefined>;

export interface ElementRect {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface ComponentHint {
  tag?: string;
  component?: string | null;
  testId?: string | null;
  ariaLabel?: string | null;
  role?: string | null;
}

export interface ElementLocator {
  kind: 'testId' | 'id' | 'component' | 'ariaLabel' | 'role' | 'text' | 'css';
  value: string;
  selector?: string | null;
  confidence: 'high' | 'medium' | 'low';
}

export interface DomContextNode {
  tag?: string | null;
  selector?: string | null;
  classNames?: string[];
  text?: string | null;
  attributes?: Record<string, string | null | undefined>;
}

export interface DomContextSnapshot {
  parent?: DomContextNode | null;
  previousSibling?: DomContextNode | null;
  nextSibling?: DomContextNode | null;
  childIndex?: number | null;
  nthOfType?: number | null;
}

export interface ReactFiberHint {
  nearestComponent?: string | null;
  ownerComponent?: string | null;
  componentStack?: string[];
  key?: string | null;
  source?: {
    fileName?: string | null;
    lineNumber?: number | null;
    columnNumber?: number | null;
  } | null;
  props?: Record<string, string | number | boolean | null>;
}

export interface QaElementSnapshot {
  selector?: string | null;
  locators?: ElementLocator[];
  classNames?: string[];
  tag?: string | null;
  text?: string | null;
  rect?: ElementRect;
  attributes?: Record<string, string | null | undefined>;
  domContext?: DomContextSnapshot;
  componentHint?: ComponentHint | null;
  reactFiber?: ReactFiberHint | null;
  style?: StyleSnapshot;
}

export type QaSeverity = 'blocker' | 'major' | 'minor' | 'trivial';

export interface QaAnnotation {
  index: number;
  memo: string;
  element: QaElementSnapshot;
  severity?: QaSeverity | null;
  expectedResult?: string | null;
  actualResult?: string | null;
}

export type QaProjectEnvironment = 'production' | 'development' | 'local' | 'unknown';

export type QaProjectContextSource = 'urlMapping' | 'meta' | 'localhost' | 'unknown';

export interface QaProjectContext {
  projectName?: string | null;
  repository?: string | null;
  repositoryUrl?: string | null;
  environment?: QaProjectEnvironment;
  source?: QaProjectContextSource;
  matchedUrl?: string | null;
  urlPattern?: string | null;
  commit?: string | null;
  branch?: string | null;
  meta?: Record<string, string | null | undefined>;
}

export interface QaScreenshotSnapshot {
  dataUrl?: string | null;
  capturedAt?: string | null;
}

export interface QaCapturePacket {
  capturedAt?: string | null;
  memo?: string | null;
  page?: {
    url?: string | null;
    title?: string | null;
  };
  projectContext?: QaProjectContext;
  viewport?: UnknownRecord;
  element?: QaElementSnapshot;
  annotations?: QaAnnotation[];
  screenshot?: QaScreenshotSnapshot;
}

export interface NormalizedQaAnnotation {
  index: number;
  memo: string;
  severity?: QaSeverity | null;
  expectedResult?: string;
  actualResult?: string;
  element: Required<
    Pick<QaElementSnapshot, 'selector' | 'tag' | 'text' | 'rect' | 'attributes'>
  > & {
    locators: ElementLocator[];
    classNames: string[];
    domContext: DomContextSnapshot;
    componentHint: ComponentHint | null;
    reactFiber: ReactFiberHint | null;
    style: StyleSnapshot;
  };
}

export interface NormalizedQaPacket {
  capturedAt: string | null | undefined;
  memo: string;
  page: {
    url: string;
    title: string;
  };
  projectContext: QaProjectContext;
  viewport: UnknownRecord;
  element: NormalizedQaAnnotation['element'];
  annotations: NormalizedQaAnnotation[];
}

export interface QaReport {
  source: 'ai' | 'fallback' | 'mixed';
  title: string;
  summary: string;
  suspectedCause: string;
  implementationHints: string[];
  acceptanceCriteria: string[];
  jiraMarkdown: string;
  packet: NormalizedQaPacket;
}

export type ShareableQaReport = Omit<QaReport, 'packet'> & {
  packet?: NormalizedQaPacket;
};

export interface PromptMessage {
  role: 'system' | 'user';
  content: string;
}
