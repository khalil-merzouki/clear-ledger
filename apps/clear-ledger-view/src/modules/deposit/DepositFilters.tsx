import { useState, type ReactNode, type RefObject } from 'react'
import {
  CalendarDays,
  ChevronDown,
  ListFilter,
  Search,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from 'lucide-react'
import { currencies } from './deposit-schema'
import { states } from './deposits'

export const initialFilters = {
  search: '',
  status: '',
  period: '',
  currency: '',
  min: '',
  max: '',
  from: '',
  to: '',
}
export type DepositFilters = typeof initialFilters

function FilterSelect({
  label,
  icon: Icon,
  value,
  onChange,
  children,
}: {
  label: string
  icon?: LucideIcon
  value: string
  onChange: (value: string) => void
  children: ReactNode
}) {
  return (
    <label className={`filter-select ${value ? 'filter-active' : ''}`}>
      {Icon && <Icon size={16} />}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
      <ChevronDown size={15} className="select-chevron" />
    </label>
  )
}

export function Filters({
  filters,
  update,
  clear,
  searchRef,
}: {
  filters: DepositFilters
  update: (key: keyof DepositFilters, value: string) => void
  clear: () => void
  searchRef: RefObject<HTMLInputElement | null>
}) {
  const [advanced, setAdvanced] = useState(false)
  const advancedFields = ['min', 'max', 'from', 'to'] as const
  const advancedCount = advancedFields.filter((key) => filters[key]).length
  const hasFilters = Object.values(filters).some(Boolean)

  return (
    <div className="filters">
      <div className="filter-bar">
        <div className="search-field">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search deposits or references"
            placeholder="Search deposits or references…"
            value={filters.search}
            ref={searchRef}
            onChange={(event) => update('search', event.target.value)}
          />
          <kbd aria-hidden="true">/</kbd>
        </div>
        <div className="filter-controls">
          <FilterSelect
            label="Deposit status"
            icon={ListFilter}
            value={filters.status}
            onChange={(value) => update('status', value)}
          >
            <option value="">All statuses</option>
            {Object.entries(states).map(([key, item]) => (
              <option key={key} value={key}>
                {item.label}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            label="Deposit date"
            icon={CalendarDays}
            value={filters.period}
            onChange={(value) => update('period', value)}
          >
            <option value="">Any date</option>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </FilterSelect>
          <FilterSelect
            label="Deposit currency"
            value={filters.currency}
            onChange={(value) => update('currency', value)}
          >
            <option value="">Currency</option>
            {currencies.map((currency) => (
              <option key={currency}>{currency}</option>
            ))}
          </FilterSelect>
          <button
            className={`button more-filters ${advancedCount ? 'filter-active' : ''}`}
            aria-expanded={advanced}
            aria-controls="more-filter-fields"
            onClick={() => setAdvanced(!advanced)}
          >
            <SlidersHorizontal size={16} /> Filters
            {advancedCount > 0 && (
              <span className="filter-count">{advancedCount}</span>
            )}
          </button>
        </div>
      </div>
      {advanced && (
        <div className="advanced" id="more-filter-fields">
          {(
            [
              ['min', 'Min. amount', 'number'],
              ['max', 'Max. amount', 'number'],
              ['from', 'From date', 'date'],
              ['to', 'Through date', 'date'],
            ] as const
          ).map(([key, label, type]) => (
            <label key={key}>
              {label}
              <input
                type={type}
                min={type === 'number' ? 0 : undefined}
                step={type === 'number' ? '0.01' : undefined}
                value={filters[key]}
                onChange={(event) => update(key, event.target.value)}
              />
            </label>
          ))}
        </div>
      )}
      {hasFilters && (
        <div className="clear-filter-row">
          <button onClick={clear}>
            <X size={14} /> Clear filters
          </button>
        </div>
      )}
    </div>
  )
}
