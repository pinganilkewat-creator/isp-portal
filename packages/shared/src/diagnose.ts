/** "Why is this customer offline?" troubleshooter. */
export type CheckState = 'ok' | 'warn' | 'fail' | 'info';
export interface DiagnosisCheck {
  key: 'account' | 'dues' | 'fup' | 'session' | 'radius' | 'ont' | 'optical' | 'olt' | 'router' | 'incident' | 'map';
  label: string;
  state: CheckState;
  detail: string;
  /** What staff should do about it */
  fix?: string;
}
export interface Diagnosis {
  customerId: string;
  username: string;
  /** One sentence: the most likely cause, or that all looks fine */
  verdict: string;
  verdictState: CheckState;
  checks: DiagnosisCheck[];
  at: string;
}
