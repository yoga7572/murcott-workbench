import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

/** A snapshot, with no file viewer actions, resource loads, link routing or HTML. */
export default function ProjectPageBody({ text }: { text: string }): React.JSX.Element {
  if (text.length > 256 * 1024) {
    return <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre>
  }
  return (
    <div className="text-sm leading-6 break-words select-text [&_h1]:text-xl [&_h2]:text-lg [&_h3]:text-base [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_pre]:overflow-x-auto [&_pre]:bg-muted [&_pre]:p-2 [&_code]:text-xs [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_th]:bg-muted [&_th]:text-left [&_td]:border [&_th]:border [&_td]:px-2 [&_th]:px-2 [&>*+*]:mt-3">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span>{alt}</span>
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
