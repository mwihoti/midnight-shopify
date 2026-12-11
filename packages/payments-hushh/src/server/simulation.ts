// Mechanical "label simulations" rule (plan §13) for the Hushh adapter.
//
// Anything that can feed `createHushhAdapter` fake chain state carries this marker; the adapter reads it
// to (a) refuse the source unless the caller opted in with `allowSimulation: true` AND the process runs
// with APP_ENV=local, and (b) report `isSimulation: true` with the label so UIs flag the results as fake.
// Kept free of imports so the real server path never pulls the in-process simulator.

export const SIMULATED_HUSHH_LABEL = 'SIMULATION - in-process compact-runtime, no chain, no proofs';

export interface HushhSimulationMarker {
  readonly simulation: true;
  readonly simulationLabel: string;
}

/** True when `value` declares itself a simulated chain source (StateReader or HushhStateSource). */
export function isSimulatedHushhSource(value: unknown): value is HushhSimulationMarker {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { simulation?: unknown; simulationLabel?: unknown };
  return v.simulation === true && typeof v.simulationLabel === 'string';
}
