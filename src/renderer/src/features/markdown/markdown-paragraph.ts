import Paragraph from '@tiptap/extension-paragraph'

/** Keep literal headings and list markers in a plain paragraph when reopening the file.
 * The stock writer already escapes inline delimiters and entity-encodes angle brackets. */
export const MarkdownParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, context) {
    const text = Paragraph.config.renderMarkdown!(node, helpers, context)
    return text
      .replace(/^( {0,3})(\d{1,9})([.)])(?=\s|$)/gm, '$1$2\\$3')
      .replace(/^( {0,3})(#{1,6}(?=\s|$)|[+-](?=\s|$)|-(?=(?: *-){2,} *$))/gm, '$1\\$2')
  },
})
