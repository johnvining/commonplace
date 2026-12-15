import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import * as db from './Database'
import type { Article } from './Database'

// "Read article" link for a work that has saved reading text, shown
// on the Work page and the read-notes page. Renders nothing when the
// work has no article (the by-work endpoint answers 200 null, so the
// check is silent). A failed-fetch shell still links — the reader is
// where the text gets pasted or refetched — but says so.
export function readArticleLabel(article: Article): string {
  if (article.fetchStatus === 'failed' || !article.wordCount) {
    return 'Read article (no text yet)'
  }
  if (article.fetchStatus === 'partial') return 'Read article (partial text)'
  return 'Read article'
}

function ReadArticleLink({ workId }: { workId: string }) {
  const [article, setArticle] = useState<Article | null>(null)

  useEffect(() => {
    if (!workId) return
    let cancelled = false
    db.getArticleByWork(workId)
      .then(found => {
        if (!cancelled) setArticle(found)
      })
      .catch(() => {
        // No link is the right failure mode here; the interceptor
        // already toasted anything worth toasting.
        if (!cancelled) setArticle(null)
      })
    return () => {
      cancelled = true
    }
  }, [workId])

  if (!article?._id) return null
  return (
    <Link className="button compact read-article-link" to={`/article/${article._id}`}>
      {readArticleLabel(article)}
    </Link>
  )
}

export default ReadArticleLink
