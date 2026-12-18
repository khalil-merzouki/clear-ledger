import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { FormEvent } from 'react'

export type ReconciliationListFilter = { search: string; page: number }

export function ReconciliationSearch({
  label,
  placeholder,
  value,
  onSearch,
}: {
  label: string
  placeholder: string
  value: string
  onSearch: (value: string) => void
}) {
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = new FormData(event.currentTarget).get('search')
    if (typeof value === 'string') onSearch(value.trim())
  }

  return (
    <form
      className="reconciliation-search"
      role="search"
      aria-label={label}
      onSubmit={search}
    >
      <label className="search-field">
        <Search size={16} aria-hidden="true" />
        <span className="sr-only">{label}</span>
        <input
          key={value}
          type="search"
          name="search"
          maxLength={120}
          defaultValue={value}
          placeholder={placeholder}
        />
      </label>
      <button className="button" type="submit">
        Search
      </button>
      {value && (
        <button
          className="text-button"
          type="button"
          onClick={() => onSearch('')}
        >
          Clear
        </button>
      )}
    </form>
  )
}

export function ReconciliationPages({
  label,
  page,
  hasNext,
  onPage,
}: {
  label: string
  page: number
  hasNext: boolean
  onPage: (page: number) => void
}) {
  if (page === 1 && !hasNext) return null
  return (
    <nav className="reconciliation-pagination" aria-label={label + ' pages'}>
      <button
        className="button"
        type="button"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
        aria-label={'Previous ' + label}
      >
        <ChevronLeft size={17} aria-hidden="true" />
      </button>
      <span>Page {page}</span>
      <button
        className="button"
        type="button"
        disabled={!hasNext}
        onClick={() => onPage(page + 1)}
        aria-label={'Next ' + label}
      >
        <ChevronRight size={17} aria-hidden="true" />
      </button>
    </nav>
  )
}
