export type Coordinate = { lat: number; lon: number };

export type RouteProfile = {
  cruiseSpeedKmh: number;
  cyclewaysAsWalking: boolean;
  signalStopProbability: number;
  signalAverageWaitSeconds: number;
  signalDecelAccelLossSeconds: number;
  signalPassSlowdownSeconds: number;
  grade2SpeedKmh: number;
  grade3OrWorseSpeedKmh: number;
  rightTurnArriveGreenProbability: number;
  rightTurnTwoStageLossSeconds: number;
  rightTurnCrosswalkSuccessProbability: number;
  rightTurnCrosswalkSuccessLossSeconds: number;
  rightTurnCrosswalkMissLossSeconds: number;
  uncontrolledRightTurnLossSeconds: number;
  majorRoadCrossingLossSeconds: number;
  majorRoadRightTurnAdditionalLossSeconds: number;
  signalYRightBranchLossSeconds: number;
  signalLeftTurnLossSeconds: number;
  uncontrolledLeftTurnLossSeconds: number;
  tJunctionTurnLossSeconds: number;
  stopSignLossSeconds: number;
  narrowUrbanLossSecondsPerKm: number;
  ascentLossSecondsPer100M: number;
  switchbackDescentLossSecondsPerKm: number;
  ferrySpeedKmh: number;
  ferryBoardingLossSeconds: number;
  maxFerryLegKm: number;
  shinkansenTravelSeconds: number;
  shinkansenTransferLossSeconds: number;
};

export type RouteStats = {
  distanceM: number;
  cyclingDistanceM: number;
  ferryDistanceM: number;
  trainDistanceM: number;
  durationS: number;
  lossS: number;
  ascentM: number;
  signals: number;
  signalRightTurns: number;
  uncontrolledRightTurns: number;
  uncontrolledLeftTurns: number;
  stopSigns: number;
  steepClimbM: number;
  switchbackDescentM: number;
  narrowUrbanM: number;
  losses: Record<string, number>;
};

export type RouteCandidate = {
  id: string;
  name: string;
  coordinates: Array<[number, number, number]>;
  stats: RouteStats;
};

export type RouteRequest = {
  id: string;
  type: 'route';
  points: Coordinate[];
  profile: RouteProfile;
  alternatives: number;
};

export type WorkerResponse =
  | { type: 'progress'; id: string; message: string; progress: number }
  | { type: 'result'; id: string; routes: RouteCandidate[] }
  | { type: 'error'; id: string; message: string };

export const DEFAULT_PROFILE: RouteProfile = {
  cruiseSpeedKmh: 27,
  cyclewaysAsWalking: false,
  signalStopProbability: 0.4,
  signalAverageWaitSeconds: 30,
  signalDecelAccelLossSeconds: 10,
  signalPassSlowdownSeconds: 2,
  grade2SpeedKmh: 16,
  grade3OrWorseSpeedKmh: 10,
  rightTurnArriveGreenProbability: 0.5,
  rightTurnTwoStageLossSeconds: 35,
  rightTurnCrosswalkSuccessProbability: 0.9,
  rightTurnCrosswalkSuccessLossSeconds: 20,
  rightTurnCrosswalkMissLossSeconds: 50,
  uncontrolledRightTurnLossSeconds: 25,
  majorRoadCrossingLossSeconds: 11,
  majorRoadRightTurnAdditionalLossSeconds: 9,
  signalYRightBranchLossSeconds: 8,
  signalLeftTurnLossSeconds: 6,
  uncontrolledLeftTurnLossSeconds: 16,
  tJunctionTurnLossSeconds: 21,
  stopSignLossSeconds: 9,
  narrowUrbanLossSecondsPerKm: 75,
  ascentLossSecondsPer100M: 240,
  switchbackDescentLossSecondsPerKm: 95,
  ferrySpeedKmh: 28,
  ferryBoardingLossSeconds: 900,
  maxFerryLegKm: 80,
  shinkansenTravelSeconds: 3420,
  shinkansenTransferLossSeconds: 1800,
};
