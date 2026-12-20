'use client';

import React, { useState, useEffect } from 'react';

interface TeamMember {
  id: string;
  owner_id: string;
  member_name: string;
  member_phone: string;
  member_email?: string;
  role: 'MANAGER' | 'VIEWER';
  field_ids: string;
  status: string;
  created_at: string;
}

interface TeamAccessManagerProps {
  fields: Array<{ id: string; name: string }>;
}

export default function TeamAccessManager({ fields }: TeamAccessManagerProps) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Form State
  const [formName, setFormName] = useState<string>('');
  const [formPhone, setFormPhone] = useState<string>('');
  const [formEmail, setFormEmail] = useState<string>('');
  const [formRole, setFormRole] = useState<'MANAGER' | 'VIEWER'>('VIEWER');
  const [selectedFieldIds, setSelectedFieldIds] = useState<string[]>([]);
  const [allFieldsSelected, setAllFieldsSelected] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const fetchMembers = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/team');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setMembers(json.data);
      }
    } catch (e) {
      console.warn('Could not fetch team members:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMembers();
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName || !formPhone) {
      showToast('Name and phone number are required');
      return;
    }

    setSubmitting(true);
    try {
      const fieldIdsPayload = allFieldsSelected ? '*' : selectedFieldIds;
      const res = await fetch('/api/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberName: formName,
          memberPhone: formPhone,
          memberEmail: formEmail || undefined,
          role: formRole,
          fieldIds: fieldIdsPayload,
        }),
      });
      const data = await res.json();

      if (data.success) {
        showToast(`Access granted to ${formName} as ${formRole}`);
        setIsFormOpen(false);
        setFormName('');
        setFormPhone('');
        setFormEmail('');
        setSelectedFieldIds([]);
        setAllFieldsSelected(true);
        fetchMembers();
      } else {
        showToast(`Failed: ${data.error}`);
      }
    } catch (err: any) {
      showToast(err.message || 'Error granting team access');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (id: string, name: string) => {
    if (!confirm(`Revoke access for ${name}? They will no longer be able to log in to these fields.`)) return;
    try {
      const res = await fetch(`/api/team?id=${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast(`Access revoked for ${name}`);
        setMembers((prev) => prev.filter((m) => m.id !== id));
      } else {
        showToast(data.error || 'Failed to revoke access');
      }
    } catch {
      showToast('Network error revoking access');
    }
  };

  const toggleFieldSelection = (fieldId: string) => {
    setAllFieldsSelected(false);
    setSelectedFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId]
    );
  };

  return (
    <div className="space-y-6">
      {toastMsg && (
        <div className="p-3 rounded-pill bg-ink text-on-dark text-xs font-medium tracking-wide">
          {toastMsg}
        </div>
      )}

      {/* Header & Add Button */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-line">
        <div>
          <h3 className="font-display text-lg font-bold text-ink">
            Shared Field Access &amp; Role Delegation
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Grant field technicians or family members their own personal logins with scoped permissions without sharing passwords.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsFormOpen(!isFormOpen)}
          className="px-4 py-1.5 rounded-pill bg-ink text-on-dark text-xs font-semibold hover:opacity-90 transition-opacity flex items-center gap-1.5 shadow-xs"
        >
          <span>{isFormOpen ? '✕ Close Form' : '+ Grant Field Access'}</span>
        </button>
      </div>

      {/* Invite Form Drawer */}
      {isFormOpen && (
        <form
          onSubmit={handleCreateInvite}
          className="p-5 rounded-panel border border-stone-200 bg-surface/80 space-y-4 text-xs font-sans shadow-sm"
        >
          <div className="font-display font-semibold text-sm text-ink pb-2 border-b border-stone-200">
            Invite Operator or Technician
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-mono text-muted uppercase mb-1">
                Collaborator Name *
              </label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Ramesh Kumar"
                className="w-full h-8 px-3 rounded-pill border border-line bg-bg text-ink text-xs focus:outline-none focus:border-sage"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-muted uppercase mb-1">
                Mobile Number *
              </label>
              <input
                type="text"
                required
                value={formPhone}
                onChange={(e) => setFormPhone(e.target.value)}
                placeholder="+91 98765 00000"
                className="w-full h-8 px-3 rounded-pill border border-line bg-bg text-ink text-xs focus:outline-none focus:border-sage"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-muted uppercase mb-1">
                Role Permission *
              </label>
              <select
                value={formRole}
                onChange={(e) => setFormRole(e.target.value as any)}
                className="w-full h-8 px-3 rounded-pill border border-line bg-bg text-ink text-xs font-medium focus:outline-none focus:border-sage cursor-pointer"
              >
                <option value="VIEWER">VIEWER (Read-only • No action buttons rendered)</option>
                <option value="MANAGER">MANAGER (Can monitor &amp; trigger/schedule irrigation)</option>
              </select>
            </div>
          </div>

          {/* Scoped Field Assignment */}
          <div className="space-y-2 pt-2 border-t border-stone-200">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono text-muted uppercase font-semibold">
                Scoped Field Access
              </span>
              <label className="flex items-center gap-1.5 cursor-pointer text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={allFieldsSelected}
                  onChange={(e) => {
                    setAllFieldsSelected(e.target.checked);
                    if (e.target.checked) setSelectedFieldIds([]);
                  }}
                  className="rounded text-sage focus:ring-sage"
                />
                <span>Grant access to All Fields</span>
              </label>
            </div>

            {!allFieldsSelected && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-panel bg-white border border-stone-200">
                {fields.map((f) => (
                  <label key={f.id} className="flex items-center gap-2 cursor-pointer text-[11px]">
                    <input
                      type="checkbox"
                      checked={selectedFieldIds.includes(f.id)}
                      onChange={() => toggleFieldSelection(f.id)}
                      className="rounded text-sage focus:ring-sage"
                    />
                    <span className="truncate">{f.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="px-3.5 py-1.5 rounded-pill border border-line bg-white text-ink text-xs font-medium hover:bg-stone-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 rounded-pill bg-ink text-on-dark text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-50 shadow-xs"
            >
              {submitting ? 'Granting...' : 'Confirm Access Grant'}
            </button>
          </div>
        </form>
      )}

      {/* Collaborators List */}
      <div className="space-y-3">
        {loading ? (
          <div className="py-6 text-center text-xs font-mono text-muted">
            Loading team memberships...
          </div>
        ) : members.length === 0 ? (
          <div className="p-6 rounded-panel border border-dashed border-stone-200 text-center space-y-1">
            <div className="text-stone-400 text-lg">👥</div>
            <div className="text-xs font-medium text-ink">No Collaborators Invited Yet</div>
            <p className="text-[11px] text-muted max-w-sm mx-auto">
              You currently have full owner access. Click &ldquo;Grant Field Access&rdquo; to invite field hands, supervisors, or agronomists.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {members.map((m) => (
              <div
                key={m.id}
                className="p-4 rounded-panel border border-stone-200 bg-white space-y-2 text-xs shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-bold text-ink text-sm block">{m.member_name}</span>
                    <span className="text-[11px] font-mono text-muted">{m.member_phone}</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-pill font-mono text-[10px] font-semibold tracking-wider ${
                      m.role === 'MANAGER'
                        ? 'bg-sage/15 text-sage border border-sage/30'
                        : 'bg-stone-100 text-stone-700 border border-stone-300'
                    }`}
                  >
                    {m.role}
                  </span>
                </div>

                <div className="pt-2 border-t border-stone-100 flex items-center justify-between text-[11px] text-muted">
                  <span>
                    Scope:{' '}
                    <strong>
                      {m.field_ids === '*' ? 'All Plots' : `${m.field_ids.split(',').length} specific plots`}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRevoke(m.id, m.member_name)}
                    className="text-stone-400 hover:text-rose-600 font-medium transition-colors"
                  >
                    Revoke Access
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
