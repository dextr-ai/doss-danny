/**
 * What `POST /daisy/guest-verification/send-door-code` sends after a passed
 * door-code check: the door code (the default), or the hotel's parking
 * registration link (`door_lock_config.parking_registration_url`).
 */
export enum DoorCodeSendContent {
  DOOR_CODE = 'door_code',
  PARKING_LINK = 'parking_link',
}
