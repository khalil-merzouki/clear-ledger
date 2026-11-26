import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowDownUp, ArrowUp, Building2, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, ChevronsUpDown, CircleDot, Clock3, Flag, Inbox, Landmark, ListFilter,
  Menu, ScanSearch, Search, ShieldCheck, SlidersHorizontal, Users, X,
} from 'lucide-react'
import {
  flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable,
} from '@tanstack/react-table'
import {
  accounts, applyAction, formatDate, formatMoney, formatTime, initialDeposits,
  inQueue, queues, roles, snapshot, states,
} from './deposits'
import { DepositDetail, Status } from './DepositDetail'

const primaryQueues = ['all', 'review', 'waiting', 'claims']
const queueIcons = { all: Inbox, review: ScanSearch, waiting: Clock3, claims: Flag }
const initialFilters = { search: '', status: '', period: '', currency: '', account: '', min: '', max: '', from: '', to: '' }
const navSections = [
  { label: 'Operations', items: [
    { key: 'deposits', label: 'Deposits', icon: Inbox },
    { key: 'reconciliation', label: 'Reconciliation', icon: ArrowDownUp },
    { key: 'claims', label: 'Recovery', icon: Flag },
  ] },
  { label: 'Administration', items: [
    { key: 'configuration', label: 'Merchant settings', icon: Building2 },
    { key: 'team', label: 'Team access', icon: Users },
  ] },
]

const columns = [
  {
    accessorKey: 'id', header: 'Deposit ID',
    cell: ({ row, table }) => <><button className="deposit-id" onClick={event => {
      event.stopPropagation()
      table.options.meta.open(row.original.id)
    }}>{row.original.id}</button><span className="cell-sub">{row.original.order}</span></>,
  },
  {
    accessorKey: 'customer', header: 'Customer',
    cell: ({ row }) => <div className="customer-cell">
      <span aria-hidden="true" className={`customer-avatar avatar-${Number(row.original.id.slice(-1)) % 5}`}>{row.original.initials}</span>
      <span>{row.original.customer}</span>
    </div>,
  },
  {
    accessorKey: 'amount', header: 'Expected amount',
    cell: ({ row }) => {
      const { amount, account } = row.original
      const { currency } = accounts[account]
      return <><strong className="money">{formatMoney(amount, currency)}</strong><span className="cell-sub">{currency}</span></>
    },
  },
  {
    accessorKey: 'state', header: 'Status',
    cell: ({ row }) => {
      const { state, review } = row.original
      const cue = { proof: 'Proof review', underpayment: 'Underpayment', overpayment: 'Overpayment' }[review]
      return <><Status state={state} />{cue && <span className="cell-sub review-cue">{cue}</span>}</>
    },
  },
  {
    accessorFn: deposit => accounts[deposit.account].name, id: 'account', header: 'Receiving account',
    cell: ({ row }) => {
      const account = accounts[row.original.account]
      return <><span className="account-name">{account.name}</span><span className="cell-sub">{account.bank} · {account.suffix}</span></>
    },
  },
  {
    accessorKey: 'createdAt', header: 'Created',
    cell: ({ getValue }) => <><span>{formatDate(getValue())}</span><span className="cell-sub">{formatTime(getValue())}</span></>,
  },
  {
    id: 'open', enableSorting: false,
    cell: () => <ChevronRight size={16} aria-hidden="true" />,
  },
]

function useDemoDeposits() {
  const [deposits, setDeposits] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('clearledger-demo-deposits-v1'))
      return Array.isArray(saved) ? saved : initialDeposits
    } catch {
      return initialDeposits
    }
  })
  useEffect(() => {
    try { localStorage.setItem('clearledger-demo-deposits-v1', JSON.stringify(deposits)) } catch { /* Session state remains available. */ }
  }, [deposits])
  return [deposits, setDeposits]
}

function Sidebar({ page, onPage, role, onRole, reviewCount, mobile, closeMobile }) {
  const user = roles[role]
  return <>
    {mobile && <button className="mobile-overlay" aria-label="Close menu" onClick={closeMobile} />}
    <aside className={`sidebar ${mobile ? 'mobile-open' : ''}`}>
      <button className="brand" onClick={() => onPage('deposits')} aria-label="ClearLedger deposits">
        <span className="brand-icon"><Landmark size={23} strokeWidth={1.8} /></span>
        <span>ClearLedger<small>MERCHANT OPERATIONS</small></span>
      </button>
      <div className="tenant">
        <span className="tenant-icon"><Building2 size={17} /></span>
        <div><strong>Northstar Commerce</strong><small>Demo workspace</small></div>
      </div>
      <nav aria-label="Main menu">
        {navSections.map(section => <div className="nav-section" key={section.label}>
          <p>{section.label}</p>
          {section.items.map(({ key, label, icon: Icon }) => <button key={key}
            aria-current={page === key ? 'page' : undefined} onClick={() => onPage(key)}>
            <Icon size={18} /><span>{label}</span>{key === 'deposits' && reviewCount > 0 && <span className="nav-count">{reviewCount}</span>}
          </button>)}
        </div>)}
      </nav>
      <div className="sidebar-bottom">
        <details className="profile">
          <summary><span className="profile-avatar">{user.initials}</span><span className="profile-name"><strong>{user.person}</strong><small>{user.label} · Demo role</small></span><ChevronsUpDown size={15} /></summary>
          <div className="role-options">
            <p>Preview as</p>
            {Object.entries(roles).map(([key, item]) => <button key={key} aria-pressed={role === key} onClick={event => {
              onRole(key)
              event.currentTarget.closest('details').open = false
              event.currentTarget.closest('details').querySelector('summary').focus()
            }}>{item.label}{role === key && <CircleDot size={14} />}</button>)}
          </div>
        </details>
      </div>
    </aside>
  </>
}

function Topbar({ page, openMobile }) {
  const current = navSections.flatMap(section => section.items).find(item => item.key === page)
  const section = navSections.find(item => item.items.includes(current))
  return <header className="topbar">
    <div className="breadcrumb">
      <button className="icon-button mobile-menu" aria-label="Open menu" onClick={openMobile}><Menu size={22} /></button>
      <span className="breadcrumb-section">{section.label}</span><ChevronRight size={14} /><strong>{current.label}</strong>
    </div>
  </header>
}

function QueueButtons({ queue, counts, onQueue }) {
  return <div className="queue-buttons" aria-label="Deposit queues">
    {primaryQueues.map(key => {
      const Icon = queueIcons[key]
      return <button key={key} className={`queue-button queue-${key}`} aria-pressed={queue === key} onClick={() => onQueue(key)}>
        <span className="queue-icon"><Icon size={19} /></span>
        <span className="queue-copy"><strong>{queues[key].label}</strong><small>{queues[key].description}</small></span>
        <span className="queue-number">{counts[key]}</span>
      </button>
    })}
  </div>
}

function FilterSelect({ label, icon: Icon, value, onChange, children }) {
  return <label className={`filter-select ${value ? 'filter-active' : ''}`}>
    {Icon && <Icon size={16} />}
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>{children}</select>
    <ChevronDown size={15} className="select-chevron" />
  </label>
}

function Filters({ filters, update, clear, searchRef }) {
  const [advanced, setAdvanced] = useState(false)
  const advancedFields = ['account', 'min', 'max', 'from', 'to']
  const advancedCount = advancedFields.filter(key => filters[key]).length
  const hasFilters = Object.values(filters).some(Boolean)

  return <div className="filters">
    <div className="filter-bar">
      <div className="search-field">
        <Search size={17} />
        <input type="search" aria-label="Search deposits or references" placeholder="Search deposits or references…" value={filters.search} ref={searchRef}
          onChange={event => update('search', event.target.value)} />
        <kbd aria-hidden="true">/</kbd>
      </div>
      <div className="filter-controls">
        <FilterSelect label="Deposit status" icon={ListFilter} value={filters.status} onChange={value => update('status', value)}>
          <option value="">All statuses</option>
          {Object.entries(states).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </FilterSelect>
        <FilterSelect label="Deposit date" icon={CalendarDays} value={filters.period} onChange={value => update('period', value)}>
          <option value="">Any date</option><option value="1">Demo today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option>
        </FilterSelect>
        <FilterSelect label="Deposit currency" value={filters.currency} onChange={value => update('currency', value)}>
          <option value="">Currency</option>{Object.values(accounts).map(({ currency }) => <option key={currency}>{currency}</option>)}
        </FilterSelect>
        <button className={`button more-filters ${advancedCount ? 'filter-active' : ''}`} aria-expanded={advanced} aria-controls="more-filter-fields" onClick={() => setAdvanced(!advanced)}>
          <SlidersHorizontal size={16} /> Filters{advancedCount > 0 && <span className="filter-count">{advancedCount}</span>}
        </button>
      </div>
    </div>
    {advanced && <div className="advanced" id="more-filter-fields">
      <label>Receiving account<select value={filters.account} onChange={event => update('account', event.target.value)}>
        <option value="">Any account</option>{Object.entries(accounts).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}
      </select></label>
      {[
        ['min', 'Min. amount', 'number'], ['max', 'Max. amount', 'number'],
        ['from', 'From date', 'date'], ['to', 'Through date', 'date'],
      ].map(([key, label, type]) => <label key={key}>{label}<input type={type} min={type === 'number' ? 0 : undefined}
        step={type === 'number' ? '0.01' : undefined} value={filters[key]} onChange={event => update(key, event.target.value)} /></label>)}
    </div>}
    {hasFilters && <div className="clear-filter-row">
      <button onClick={clear}><X size={14} /> Clear filters</button>
    </div>}
  </div>
}

function matchesFilters(deposit, filters) {
  const search = filters.search.trim().toLowerCase()
  const date = deposit.createdAt.slice(0, 10)
  const daysBefore = (Date.parse(snapshot) - Date.parse(date)) / 86400000
  return (!search || [deposit.id, deposit.order, deposit.reference, deposit.customer].some(value => value.toLowerCase().includes(search))) &&
    (!filters.status || deposit.state === filters.status) &&
    (!filters.currency || accounts[deposit.account].currency === filters.currency) &&
    (!filters.account || deposit.account === filters.account) &&
    (!filters.period || (daysBefore >= 0 && daysBefore < Number(filters.period))) &&
    (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to) &&
    (filters.min === '' || deposit.amount >= Number(filters.min)) &&
    (filters.max === '' || deposit.amount <= Number(filters.max))
}

function DepositTable({ table, hasFilters }) {
  const currentRows = table.getRowModel().rows
  const total = table.getPrePaginationRowModel().rows.length
  const { pageIndex, pageSize } = table.getState().pagination
  const first = pageIndex * pageSize + 1
  return <>
    <div className="table-scroll">
      <table className="deposit-table" aria-label="Deposits">
        <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header => {
          const sorted = header.column.getIsSorted()
          const Icon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ChevronsUpDown
          return <th key={header.id} scope="col" className={`col-${header.column.id}`} aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}>
            {header.column.getCanSort() ? <button onClick={header.column.getToggleSortingHandler()}>
              {flexRender(header.column.columnDef.header, header.getContext())}<Icon size={13} />
            </button> : <span className="sr-only">Open details</span>}
          </th>
        })}</tr>)}</thead>
        <tbody>{currentRows.map(row => <tr key={row.id} onClick={event => {
          event.currentTarget.querySelector('.deposit-id').focus({ preventScroll: true })
          table.options.meta.open(row.original.id)
        }}>
          {row.getVisibleCells().map(cell => <td className={`col-${cell.column.id}`} key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {!total && <div className="empty">
      <span><Search size={22} /></span><h3>No deposits found</h3>
      <p>{hasFilters ? 'Try changing the search or filters.' : 'This queue has no deposits.'}</p>
    </div>}
    <footer className="table-footer">
      <span aria-live="polite">{total ? `Showing ${first}–${first + currentRows.length - 1} of ${total} deposits` : '0 deposits'}</span>
      <div className="pagination" aria-label="Deposit pages">
        <button className="icon-button" aria-label="Previous page" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}><ChevronLeft size={17} /></button>
        {Array.from({ length: table.getPageCount() }, (_, page) => <button key={page} className="page-number" aria-label={`Page ${page + 1}`}
          aria-current={pageIndex === page ? 'page' : undefined} onClick={() => table.setPageIndex(page)}>{page + 1}</button>)}
        <button className="icon-button" aria-label="Next page" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}><ChevronRight size={17} /></button>
      </div>
    </footer>
  </>
}

function AdminPreview({ page, role }) {
  if (role !== 'admin') return <div className="admin-preview empty">
    <span><ShieldCheck size={25} /></span><h3>Admin access required</h3>
    <p>Choose Admin in the demo role menu to preview this view.</p>
  </div>

  return <div className="admin-preview table-scroll">
    {page === 'team' ? <table className="deposit-table">
      <thead><tr><th>Team member</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
      <tbody>{Object.entries(roles).map(([id, item]) => <tr key={id}>
        <td>{item.person}</td><td>{item.person.toLowerCase().replace(' ', '.')}@northstar.example</td><td>{item.label}</td><td>Active</td>
      </tr>)}</tbody>
    </table> : <table className="deposit-table">
      <thead><tr><th>Receiving account</th><th>Currency</th><th>BIC / SWIFT</th><th>Routing</th></tr></thead>
      <tbody>{Object.values(accounts).map(item => <tr key={item.currency}>
        <td>{item.name}<span className="cell-sub">{item.bank} · {item.suffix}</span></td><td>{item.currency}</td><td>{item.bic}</td><td>Default · Active</td>
      </tr>)}</tbody>
    </table>}
  </div>
}

const pageHeadings = {
  deposits: ['Deposits', 'Monitor bank transfers, review payment proofs, and resolve exceptions.'],
  reconciliation: ['Reconciliation', 'Compare incoming bank receipts with expected deposits.'],
  claims: ['Recovery', 'Follow up on provisionally accepted deposits awaiting bank receipt.'],
  configuration: ['Merchant settings', 'Preview receiving accounts and their currency defaults.'],
  team: ['Team access', 'Preview merchant users and their assigned roles.'],
}

export function App() {
  const [page, setPage] = useState('deposits')
  const [queue, setQueue] = useState('all')
  const [role, setRole] = useState('agent')
  const [deposits, setDeposits] = useDemoDeposits()
  const [filters, setFilters] = useState(initialFilters)
  const [sorting, setSorting] = useState([{ id: 'createdAt', desc: true }])
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 8 })
  const [selected, setSelected] = useState(null)
  const [mobile, setMobile] = useState(false)
  const [notice, setNotice] = useState('')
  const searchRef = useRef(null)

  const activeQueue = page === 'deposits' ? queue : page
  const counts = Object.fromEntries(primaryQueues.map(key => [key, deposits.filter(deposit => inQueue(deposit, key)).length]))
  const data = deposits.filter(deposit => inQueue(deposit, activeQueue) && matchesFilters(deposit, filters))
  const table = useReactTable({
    data, columns,
    state: { sorting, pagination },
    onSortingChange: setSorting, onPaginationChange: setPagination,
    getRowId: deposit => deposit.id,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: false, meta: { open: setSelected },
  })
  const pageRows = table.getRowModel().rows
  const selectedIndex = pageRows.findIndex(row => row.id === selected)
  const currentDeposit = deposits.find(deposit => deposit.id === selected)
  const isAdminPage = page === 'team' || page === 'configuration'
  const hasFilters = Object.values(filters).some(Boolean)

  useEffect(() => {
    const handleKey = event => {
      if (event.key !== '/' || selected || !searchRef.current || event.ctrlKey || event.metaKey || event.altKey ||
        event.target.closest?.('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      searchRef.current.focus()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [selected])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timeout)
  }, [notice])

  const clear = () => {
    setFilters(initialFilters)
    table.setPageIndex(0)
  }

  const selectQueue = key => {
    setQueue(key)
    setFilters(current => ({ ...current, status: '' }))
    table.setPageIndex(0)
  }

  const changePage = key => {
    setPage(key)
    setQueue('all')
    setMobile(false)
    clear()
  }

  const changeDeposit = (id, reason, code) => {
    const updated = applyAction(currentDeposit, id, role, reason, code)
    if (updated === currentDeposit) return
    setDeposits(previous => previous.map(deposit => deposit.id === updated.id ? updated : deposit))
    const maxPage = Math.max(0, Math.ceil((data.length - 1) / pagination.pageSize) - 1)
    if ((!inQueue(updated, activeQueue) || !matchesFilters(updated, filters)) && pagination.pageIndex > maxPage) {
      table.setPageIndex(maxPage)
    }
    setNotice(`${updated.id} updated · ${states[updated.state].label}`)
  }

  return <div className="app">
    <Sidebar page={page} onPage={changePage} role={role} onRole={setRole} reviewCount={counts.review} mobile={mobile} closeMobile={() => setMobile(false)} />
    <div className="workspace">
      <Topbar page={page} openMobile={() => setMobile(true)} />
      <main className="content">
        <section className="page-heading">
          <div><h1>{pageHeadings[page][0]}</h1><p>{pageHeadings[page][1]}</p></div>
          {!isAdminPage && <span className="snapshot" title="Date filters use this demo snapshot"><CalendarDays size={17} /> 24 November 2026</span>}
        </section>
        {page === 'deposits' && <QueueButtons queue={queue} counts={counts} onQueue={selectQueue} />}
        {isAdminPage ? <AdminPreview page={page} role={role} /> : (
          <section className="table-panel" aria-label={queues[activeQueue].label}>
            <div className="panel-heading">
              <div><h2>{queues[activeQueue].label}</h2><span>{data.length}</span></div>
              {page === 'deposits' && queue !== 'all' && <button className="text-button" onClick={() => selectQueue('all')}>View all deposits</button>}
            </div>
            <Filters filters={filters} searchRef={searchRef} clear={clear} update={(key, value) => {
              setFilters(current => ({ ...current, [key]: value }))
              table.setPageIndex(0)
            }} />
            <DepositTable table={table} hasFilters={hasFilters} />
          </section>
        )}
      </main>
    </div>
    {notice && <div className="notice" role="status"><CircleDot size={17} />{notice}</div>}
    {currentDeposit && <DepositDetail deposit={currentDeposit} role={role} onClose={() => setSelected(null)} onAction={changeDeposit}
      previous={selectedIndex > 0 ? () => setSelected(pageRows[selectedIndex - 1].id) : null}
      next={selectedIndex >= 0 && selectedIndex < pageRows.length - 1 ? () => setSelected(pageRows[selectedIndex + 1].id) : null} />}
  </div>
}
