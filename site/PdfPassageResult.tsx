import React from 'react'
import { Link } from 'react-router'
import document_img from 'url:./icons/document.svg'
import { joinAuthorNames } from './authorsDisplay'
import { formatYear } from './utils'

function highlight(text: any, query: any) {
  if (!text || !query) return text
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className="search-highlight">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  )
}

// A passage from an attached PDF's text layer, in find results.
// It ranks in the same list as notes, weighted below them (and
// below actively highlighted material) at equal relevance.
// Clicking opens the reader at that page.
export default function PdfPassageResult({ item, query }: any) {
  const authors = item.work?.authors?.length ? joinAuthorNames(item.work.authors) : null
  const title = item.work?.name || item.filename
  return (
    <Link to={`/pdf/${item.pdfId}?page=${item.page}`}>
      <div className="result-box">
        <div className="result-box header">
          <img src={document_img} />
          <span className="truncate">
            {authors ? <>{highlight(authors, query)},&nbsp;</> : null}
            <em>{highlight(title, query)}</em>
            {item.work?.year ? <span className="date">&nbsp;{formatYear(item.work.year)}</span> : null}
            <span className="date">&nbsp;p. {item.page}</span>
          </span>
          {item._semantic ? <span className="semantic-badge">~</span> : null}
        </div>
        <div className="result-box-snippet">{highlight(item.snippet, query)}</div>
      </div>
    </Link>
  )
}
