export type OrgType = 'hospital' | 'blood_bank';

export type VerificationStatus = 'unverified' | 'verified' | 'suspended';

export type SharingLevel = 'private' | 'matching_only' | 'network_shared';

export type StorageType =
  | 'cold_chain_2_8'
  | 'ultra_cold_minus20'
  | 'platelet_20_24'
  | 'ambient_15_25';

export type UrgencyLevel = 'low' | 'medium' | 'high' | 'critical';

export type RequestStatus =
  | 'Pending'
  | 'Matching'
  | 'Matched'
  | 'Awaiting Approval'
  | 'Partially Fulfilled'
  | 'Fulfilled'
  | 'Cancelled'
  | 'Expired';

export type TransferStatus =
  | 'Requested'
  | 'Awaiting Approvals'
  | 'Approved'
  | 'Reserved'
  | 'Dispatched'
  | 'In Transit'
  | 'Delivered'
  | 'Accepted'
  | 'Rejected'
  | 'Cancelled'
  | 'Delayed'
  | 'Condition Review Required';

export type ProvenanceKind = 'reported' | 'predicted' | 'outdated' | 'synthetic' | 'simulated';

export interface TwinSocketEvent {
  type: string;
  sourceEngine?: string;
  entityType?: string;
  entityId?: number | null;
  dataSource?: 'reported' | 'predicted' | 'simulated' | 'synthetic';
  payload?: Record<string, unknown>;
  createdAt?: string;
}
