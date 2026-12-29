"use client"

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { adminApi, marketApi } from '../lib/services'
import { EmptyState, ErrorState, Skeleton, StatusBadge } from '../components/UI'

const emptyForm = {
  assetId: '',
  networkId: '',
  depositEnabled: true,
  withdrawalEnabled: true,
  minimumDeposit: '0',
  minimumWithdrawal: '0',
  withdrawalFee: '0',
  requiredConfirmations: 0,
}

export default function AdminAssetNetworksPage() {
  const [form, setForm] = useState(emptyForm)
  const [editing, setEditing] = useState(false)
  const [simulationAssetId, setSimulationAssetId] = useState('')
  const queryClient = useQueryClient()
  const mappings = useQuery({
    queryKey: ['admin-asset-networks'],
    queryFn: async () => (await adminApi.assetNetworks()).data.data.mappings,
  })
  const assets = useQuery({
    queryKey: ['assets'],
    queryFn: async () => (await marketApi.assets()).data.data.assets,
  })
  const networks = useQuery({
    queryKey: ['networks'],
    queryFn: async () => (await marketApi.networks()).data.data.networks,
  })

  const save = useMutation({
    mutationFn: (data) => adminApi.saveAssetNetwork(data),
    onSuccess: () => {
      toast.success('Asset network mapping saved')
      setForm(emptyForm)
      setEditing(false)
      queryClient.invalidateQueries({ queryKey: ['admin-asset-networks'] })
      queryClient.invalidateQueries({ queryKey: ['asset-networks'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to save mapping'),
  })

  const createSimulationNetwork = useMutation({
    mutationFn: (assetId) => adminApi.createAssetSimulationNetwork({ assetId }),
    onSuccess: (response) => {
      const { network, duplicate } = response.data.data
      toast.success(duplicate
        ? `${network.networkCode} is already mapped to this asset`
        : `${network.networkCode} created and mapped`)
      setSimulationAssetId('')
      queryClient.invalidateQueries({ queryKey: ['networks'] })
      queryClient.invalidateQueries({ queryKey: ['admin-asset-networks'] })
      queryClient.invalidateQueries({ queryKey: ['asset-networks'] })
    },
    onError: (error) => toast.error(error.response?.data?.message || 'Unable to create simulation network'),
  })

  const beginEdit = (mapping) => {
    setForm({
      assetId: mapping.assetId,
      networkId: mapping.networkId,
      depositEnabled: mapping.depositEnabled,
      withdrawalEnabled: mapping.withdrawalEnabled,
      minimumDeposit: String(mapping.minimumDeposit),
      minimumWithdrawal: String(mapping.minimumWithdrawal),
      withdrawalFee: String(mapping.withdrawalFee),
      requiredConfirmations: mapping.requiredConfirmations,
    })
    setEditing(true)
  }

  const submit = (event) => {
    event.preventDefault()
    save.mutate({
      ...form,
      requiredConfirmations: Number(form.requiredConfirmations),
    })
  }

  const reset = () => {
    setForm(emptyForm)
    setEditing(false)
  }

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div><span className="eyebrow">MARKET CONFIGURATION</span><h1>Asset networks</h1></div>
      </div>
      <div className="notice">
        Each row connects one asset to one network. An asset ID appearing on multiple rows is expected when that asset supports multiple networks.
        Demo network labels do not imply real blockchain support.
      </div>
      <section className="panel">
        <div className="panel-heading">
          <div><span className="eyebrow">SIMULATION SETUP</span><h2>Create an asset-specific demo network</h2></div>
        </div>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault()
            createSimulationNetwork.mutate(simulationAssetId)
          }}
        >
          <div className="field-grid">
            <label>
              Asset
              <select
                required
                value={simulationAssetId}
                onChange={(event) => setSimulationAssetId(event.target.value)}
                disabled={assets.isLoading || assets.isError}
              >
                <option value="">Select asset</option>
                {assets.data?.map((asset) => (
                  <option value={asset.id} key={asset.id}>{asset.symbol} — {asset.name}</option>
                ))}
              </select>
            </label>
            <div className="network-spec">
              <div><span>Generated network label</span><strong>{assets.data?.find((asset) => asset.id === simulationAssetId)?.symbol || 'ASSET'}_SIM</strong></div>
              <div><span>Effect</span><strong>Creates demo mapping</strong></div>
            </div>
          </div>
          <div className="heading-actions">
            <button className="button primary" type="submit" disabled={!simulationAssetId || createSimulationNetwork.isPending}>
              {createSimulationNetwork.isPending ? 'Creating…' : 'Create simulation network'}
            </button>
          </div>
        </form>
      </section>
      <div className="content-grid admin-assets-grid">
        <section className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">{editing ? 'EDIT PAIR' : 'NEW PAIR'}</span><h2>{editing ? 'Update mapping settings' : 'Add asset network'}</h2></div>
          </div>
          {assets.isError || networks.isError ? <ErrorState /> : (
            <form className="form-stack" onSubmit={submit}>
              <label>
                Asset
                <select
                  required
                  disabled={editing || assets.isLoading}
                  value={form.assetId}
                  onChange={(event) => setForm({ ...form, assetId: event.target.value })}
                >
                  <option value="">Select asset</option>
                  {assets.data?.map((asset) => (
                    <option value={asset.id} key={asset.id}>{asset.symbol} — {asset.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Network
                <select
                  required
                  disabled={editing || networks.isLoading}
                  value={form.networkId}
                  onChange={(event) => setForm({ ...form, networkId: event.target.value })}
                >
                  <option value="">Select network</option>
                  {networks.data?.map((network) => (
                    <option value={network.id} key={network.id}>
                      {network.networkCode} — {network.name}{network.isActive ? '' : ' (inactive)'}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field-grid">
                <label>Minimum deposit<input type="number" min="0" step="any" value={form.minimumDeposit} onChange={(event) => setForm({ ...form, minimumDeposit: event.target.value })} required /></label>
                <label>Minimum withdrawal<input type="number" min="0" step="any" value={form.minimumWithdrawal} onChange={(event) => setForm({ ...form, minimumWithdrawal: event.target.value })} required /></label>
                <label>Withdrawal fee<input type="number" min="0" step="any" value={form.withdrawalFee} onChange={(event) => setForm({ ...form, withdrawalFee: event.target.value })} required /></label>
                <label>Required confirmations<input type="number" min="0" step="1" value={form.requiredConfirmations} onChange={(event) => setForm({ ...form, requiredConfirmations: event.target.value })} required /></label>
              </div>
              <label className="check-row"><input type="checkbox" checked={form.depositEnabled} onChange={(event) => setForm({ ...form, depositEnabled: event.target.checked })} />Enable deposits</label>
              <label className="check-row"><input type="checkbox" checked={form.withdrawalEnabled} onChange={(event) => setForm({ ...form, withdrawalEnabled: event.target.checked })} />Enable withdrawals</label>
              <div className="heading-actions">
                <button className="button primary" type="submit" disabled={save.isPending || assets.isLoading || networks.isLoading}>
                  {save.isPending ? 'Saving…' : editing ? 'Save changes' : 'Add mapping'}
                </button>
                {editing && <button className="button secondary" type="button" onClick={reset}>Cancel</button>}
              </div>
            </form>
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div><span className="eyebrow">DATABASE MAPPINGS</span><h2>Supported asset/network pairs</h2></div>
          </div>
          {mappings.isLoading ? <Skeleton rows={6} /> : mappings.isError ? <ErrorState /> : mappings.data?.length ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Asset</th><th>Network</th><th>Deposit</th><th>Withdrawal</th><th>Minimums / fee</th><th>Action</th></tr></thead>
                <tbody>
                  {mappings.data.map((mapping) => (
                    <tr key={mapping.id}>
                      <td><strong>{mapping.assetSymbol}</strong><small>{mapping.assetName}</small></td>
                      <td><strong>{mapping.networkCode}</strong><small>{mapping.networkName}</small></td>
                      <td><StatusBadge status={mapping.depositEnabled ? 'ENABLED' : 'DISABLED'} /></td>
                      <td><StatusBadge status={mapping.withdrawalEnabled ? 'ENABLED' : 'DISABLED'} /></td>
                      <td>
                        <small>Deposit {mapping.minimumDeposit} · Withdraw {mapping.minimumWithdrawal}</small>
                        <small>Fee {mapping.withdrawalFee} · Confirms {mapping.requiredConfirmations}</small>
                      </td>
                      <td><button className="button secondary small" type="button" onClick={() => beginEdit(mapping)}>Edit</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="No asset networks" detail="Add a pair using the form to make that network available for the asset." />}
        </section>
      </div>
    </div>
  )
}
