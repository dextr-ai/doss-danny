import {
  buildChatEmail,
  emailSubject,
  htmlToEmailHtml,
  invalidEmailDestinationField,
  markdownV2ToEmailHtml,
  parseEmailRecipients,
  toEmailHtml,
} from '@/services/notification/emailFormatting';

describe('htmlToEmailHtml', () => {
  it('keeps the Telegram tags and turns line breaks into <br>', () => {
    expect(
      htmlToEmailHtml('<b>New booking</b>\n  <i>Room</i>: <code>101</code>'),
    ).toBe('<b>New booking</b><br>\n<i>Room</i>: <code>101</code>');
  });

  it('drops unknown tags and re-escapes text so guest input cannot inject markup', () => {
    expect(
      htmlToEmailHtml(
        '<script>alert(1)</script>Guest: &lt;img src=x onerror=1&gt;',
      ),
    ).toBe('alert(1)Guest: &lt;img src=x onerror=1&gt;');
  });

  it('keeps http links and drops javascript links', () => {
    expect(
      htmlToEmailHtml('<a href="https://x.test/r?a=1&amp;b=2">rec</a>'),
    ).toBe('<a href="https://x.test/r?a=1&amp;b=2">rec</a>');
    expect(htmlToEmailHtml('<a href="javascript:alert(1)">x</a>')).toBe(
      '<a>x</a>',
    );
  });

  it('leaves line breaks inside <pre> alone', () => {
    expect(htmlToEmailHtml('<pre>a\n  b</pre>\nc')).toBe(
      '<pre>a\n  b</pre><br>\nc',
    );
  });
});

describe('markdownV2ToEmailHtml', () => {
  it('maps bold, italic, links and resolves escapes', () => {
    expect(
      markdownV2ToEmailHtml(
        '*Guest\\:* _Jane_ \\- [Open](https://x.test) 10\\.5',
      ),
    ).toBe(
      '<b>Guest:</b> <i>Jane</i> - <a href="https://x.test">Open</a> 10.5',
    );
  });

  it('keeps escaped characters inside a link', () => {
    expect(
      markdownV2ToEmailHtml('[Room \\(A\\)](https://x.test/a\\)b) after'),
    ).toBe('<a href="https://x.test/a)b">Room (A)</a> after');
  });

  it('closes formatting left open', () => {
    expect(markdownV2ToEmailHtml('*bold')).toBe('<b>bold</b>');
  });
});

describe('toEmailHtml', () => {
  it('escapes plain text', () => {
    expect(toEmailHtml('a < b\nc')).toBe('a &lt; b<br>\nc');
  });
});

describe('emailSubject', () => {
  it('uses the first non-empty line without emoji', () => {
    expect(emailSubject('\n🚨 New Guest Escalation\nCustomer Phone: +1')).toBe(
      'New Guest Escalation',
    );
  });

  it('cuts a long line', () => {
    const subject = emailSubject('x'.repeat(300));
    expect(subject).toHaveLength(120);
    expect(subject.endsWith('…')).toBe(true);
  });

  it('falls back when there is no text', () => {
    expect(emailSubject('🎉')).toBe('Dextr alert');
  });
});

describe('buildChatEmail', () => {
  it('builds subject, HTML and text and leaves the buttons out', () => {
    const email = buildChatEmail({
      message: '✅ <b>Payment received</b>\nAmount: $120',
      parseMode: 'HTML',
      actions: [[{ text: 'Switch to Danny', data: 'handback' }]],
    });

    expect(email.subject).toBe('Payment received');
    expect(email.htmlBody).toContain('<b>Payment received</b><br>');
    expect(email.htmlBody).not.toContain('Switch to Danny');
    expect(email.textBody).toMatch(
      /^✅ Payment received\nAmount: \$120\n\nThis is an automated alert/,
    );
  });
});

describe('parseEmailRecipients', () => {
  it('splits on commas and semicolons and trims', () => {
    expect(parseEmailRecipients(' a@x.test, b@x.test;c@x.test ,')).toEqual([
      'a@x.test',
      'b@x.test',
      'c@x.test',
    ]);
  });
});

describe('invalidEmailDestinationField', () => {
  it('accepts address lists and empty columns', () => {
    expect(
      invalidEmailDestinationField({
        telegram_check_in_group_id: 'frontdesk@hotel.test',
        telegram_alerts_group_id: 'a@hotel.test, b@hotel.test',
        telegram_transcript_group_id: '',
      }),
    ).toBeNull();
  });

  it('names the first column holding a chat id or a bad address', () => {
    expect(
      invalidEmailDestinationField({
        telegram_check_in_group_id: 'frontdesk@hotel.test',
        telegram_alerts_group_id: '-100123456',
      }),
    ).toBe('telegram_alerts_group_id');
    expect(
      invalidEmailDestinationField({ telegram_check_in_group_id: ' , ' }),
    ).toBe('telegram_check_in_group_id');
  });
});
