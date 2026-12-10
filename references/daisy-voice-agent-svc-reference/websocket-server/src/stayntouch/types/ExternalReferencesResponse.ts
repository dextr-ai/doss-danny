export interface StayntouchExternalReference {
  value: string;
  description: string;
  type: 'ROOM_PIN' | 'VERIFIED_STATUS' | (string & {});
  interface: string | null;
  primary: boolean;
}

export interface ExternalReferencesResponse {
  id: number;
  hotel_id: number;
  confirmation_number: string;
  status: string;
  arrival_date: string;
  departure_date: string;
  created_date: string;
  updated_date: string;
  external_references: StayntouchExternalReference[];
}
