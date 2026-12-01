/** send-feishu-message 插件实例入参类型 */
export interface SendFeishuMessageForAppointmentStatusChangeOneInput {
  appointment_id: string;
  old_status: string;
  new_status: string;
  receiver_users: string[];
  receiver_groups?: string[];
  streamer_nickname?: string;
  streamer_sph_id?: string;
}

/** send-feishu-message 插件实例出参类型 */
export interface SendFeishuMessageForAppointmentStatusChangeOneOutput {
  success: boolean;
}
