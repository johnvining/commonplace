import { useRef, useState } from 'react'
import { Link } from 'react-router'
import * as db from './Database'
import type { PdfFileRecord } from './Database'
import { showToast } from './Toast'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// PDFs attached to this Work. The list is the reading picker: each
// filename row opens the reader. Adding lives in the Work page Add
// row (WorkPdfsAdd below); Work owns the list state so an upload
// refreshes the rows.
export function WorkPdfsList({
  pdfs,
  onRemove,
}: {
  pdfs: PdfFileRecord[]
  onRemove: (pdf: PdfFileRecord) => void
}) {
  if (pdfs.length === 0) return null
  return (
    <div className="work-pdfs">
      <ul className="work-pdfs-list">
        {pdfs.map(pdf => (
          <li key={pdf._id} className="work-pdfs-row">
            <Link className="work-pdfs-name" to={`/pdf/${pdf._id}`}>
              {pdf.filename}
            </Link>
            <span className="work-pdfs-meta">
              {[
                pdf.pageCount ? `${pdf.pageCount} pages` : null,
                formatSize(pdf.size),
                pdf.highlightCount
                  ? `${pdf.highlightCount} highlight${pdf.highlightCount === 1 ? '' : 's'}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <button
              className="work-quiet-action work-pdfs-remove"
              onClick={() => onRemove(pdf)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

// Add PDF button + drop target for the Work page Add row. Uploading
// bytes already stored links the existing file instead of
// duplicating it (server dedupes by hash).
export function WorkPdfsAdd({
  workId,
  onUploaded,
}: {
  workId: string
  onUploaded: () => void
}) {
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const upload = async (files: FileList | File[]) => {
    const pdfFiles = Array.from(files).filter(
      file =>
        file.type === 'application/pdf' ||
        file.name.toLowerCase().endsWith('.pdf'),
    )
    if (pdfFiles.length === 0) {
      showToast({ kind: 'error', message: 'That is not a PDF.' })
      return
    }
    setUploading(true)
    try {
      for (const file of pdfFiles) {
        const { existed } = await db.uploadPdf(workId, file)
        showToast({
          kind: 'success',
          message: existed
            ? 'That PDF was already stored; linked to this work.'
            : `Added ${file.name}.`,
        })
      }
      onUploaded()
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setUploading(false)
    }
  }

  return (
    <span
      className={'work-pdfs-drop' + (dragging ? ' dragging' : '')}
      onDragOver={event => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        void upload(event.dataTransfer.files)
      }}
    >
      <button
        className="button compact"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? 'Uploading…' : 'Add PDF'}
      </button>
      <span>or drop a PDF here</span>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        aria-label="Upload PDF"
        onChange={event => {
          if (event.target.files) void upload(event.target.files)
          event.target.value = ''
        }}
      />
    </span>
  )
}
