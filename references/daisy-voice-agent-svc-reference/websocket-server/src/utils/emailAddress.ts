const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Whether the text is an email address `EmailService.sendEmail` accepts. */
export function isEmailAddress(text: string): boolean {
  return EMAIL_REGEX.test(text);
}
