import {
  buildSlackMessage,
  escapeSlackText,
  htmlToSlackMrkdwn,
  markdownV2ToSlackMrkdwn,
  SLACK_MAX_TEXT_LENGTH,
  SLACK_SECTION_MAX_LENGTH,
  slackTextToPlain,
  splitIntoSections,
  toSlackMrkdwn,
} from '@/services/notification/slackFormatting';

describe('escapeSlackText', () => {
  it('turns Slack control characters into entities', () => {
    expect(escapeSlackText('a & b <@U123> <!channel>')).toBe(
      'a &amp; b &lt;@U123&gt; &lt;!channel&gt;',
    );
  });
});

describe('htmlToSlackMrkdwn', () => {
  it('converts the Telegram HTML subset', () => {
    expect(
      htmlToSlackMrkdwn(
        '<b>Guest Phone:</b> +1415 <i>vip</i> <s>old</s> <code>x</code>',
      ),
    ).toBe('*Guest Phone:* +1415 _vip_ ~old~ `x`');
  });

  it('keeps guest text literal and escaped', () => {
    expect(htmlToSlackMrkdwn('<b>Hi</b> &lt;@U123&gt; &amp; *stars*')).toBe(
      '*Hi* &lt;@U123&gt; &amp; *stars*',
    );
  });

  it('turns links into Slack links and protects the url', () => {
    expect(
      htmlToSlackMrkdwn('<a href="https://x.test/a?b=1&amp;c=2">Pay now</a>'),
    ).toBe('<https://x.test/a?b=1&amp;c=2|Pay now>');
    expect(htmlToSlackMrkdwn('<a href="https://x.test/a|b">t</a>')).toBe(
      '<https://x.test/a%7Cb|t>',
    );
  });

  it('keeps pre blocks and drops template indentation elsewhere', () => {
    expect(htmlToSlackMrkdwn('    <b>Title</b>\n    line two')).toBe(
      '*Title*\nline two',
    );
    expect(htmlToSlackMrkdwn('<pre>  a\n  b</pre>')).toBe(
      '\n```\n  a\n  b\n```\n',
    );
  });
});

describe('markdownV2ToSlackMrkdwn', () => {
  it('maps emphasis, resolves escapes and drops underline', () => {
    expect(
      markdownV2ToSlackMrkdwn('*bold* _it_ ~gone~ __under__ 1\\. a\\-b'),
    ).toBe('*bold* _it_ ~gone~ under 1. a-b');
  });

  it('converts links and escapes control characters', () => {
    expect(markdownV2ToSlackMrkdwn('[site](https://x.test) <@U1> &')).toBe(
      '<https://x.test|site> &lt;@U1&gt; &amp;',
    );
  });

  it('leaves code untouched apart from escaping', () => {
    expect(markdownV2ToSlackMrkdwn('`a*b_c`')).toBe('`a*b_c`');
  });
});

describe('toSlackMrkdwn', () => {
  it('escapes plain text and converts by parse mode', () => {
    expect(toSlackMrkdwn('a < b')).toBe('a &lt; b');
    expect(toSlackMrkdwn('<b>x</b>', 'HTML')).toBe('*x*');
    expect(toSlackMrkdwn('*x*', 'MarkdownV2')).toBe('*x*');
  });
});

describe('slackTextToPlain', () => {
  it('reduces mentions and links to readable text and decodes entities', () => {
    expect(
      slackTextToPlain(
        '<@U123> towels in <#C9|front-desk> now, see <https://x.test|this> or <https://y.test> &amp; &lt;3 <!here>',
      ),
    ).toBe('towels in #front-desk now, see this or https://y.test & <3 @here');
  });
});

describe('splitIntoSections', () => {
  it('keeps short text in one section', () => {
    expect(splitIntoSections('a\nb')).toEqual(['a\nb']);
  });

  it('splits on line breaks and hard-splits long lines', () => {
    const chunks = splitIntoSections(
      ['x'.repeat(8), 'y'.repeat(8)].join('\n'),
      10,
    );
    expect(chunks).toEqual(['x'.repeat(8), 'y'.repeat(8)]);
    const long = splitIntoSections('z'.repeat(25), 10);
    expect(long).toEqual(['z'.repeat(10), 'z'.repeat(10), 'z'.repeat(5)]);
    expect(long.every((c) => c.length <= 10)).toBe(true);
  });
});

describe('buildSlackMessage', () => {
  it('sends plain text without blocks when there are no buttons', () => {
    expect(
      buildSlackMessage({ message: '<b>Hi</b>', parseMode: 'HTML' }),
    ).toEqual({
      text: '*Hi*',
    });
  });

  it('builds sections and one actions block per button row', () => {
    const { text, blocks } = buildSlackMessage({
      message: 'Confirm?',
      actions: [
        [{ text: 'Send', data: 'mgr_send' }],
        [
          { text: 'Barge', data: 'mgr_barge' },
          { text: 'Other', data: 'x' },
        ],
      ],
    });

    expect(text).toBe('Confirm?');
    expect(blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: 'Confirm?' } },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'daisy_action_0_0',
            text: { type: 'plain_text', text: 'Send', emoji: true },
            value: 'mgr_send',
          },
        ],
      },
      {
        type: 'actions',
        elements: [
          expect.objectContaining({
            action_id: 'daisy_action_1_0',
            value: 'mgr_barge',
          }),
          expect.objectContaining({
            action_id: 'daisy_action_1_1',
            value: 'x',
          }),
        ],
      },
    ]);
  });

  it('truncates a message over the limit and splits sections', () => {
    const { text, blocks } = buildSlackMessage({
      message: `${'a'.repeat(SLACK_SECTION_MAX_LENGTH)}\n${'b'.repeat(SLACK_MAX_TEXT_LENGTH)}`,
      actions: [[{ text: 'Go', data: 'go' }]],
    });

    expect(text.length).toBeLessThanOrEqual(SLACK_MAX_TEXT_LENGTH + 20);
    expect(text.endsWith('(truncated)')).toBe(true);
    const sections = (
      blocks as Array<{ type: string; text?: { text: string } }>
    )
      .filter((b) => b.type === 'section')
      .map((b) => b.text!.text);
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.every((s) => s.length <= SLACK_SECTION_MAX_LENGTH)).toBe(
      true,
    );
  });
});
