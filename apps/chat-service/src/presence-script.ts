// Both keys share a Redis hash slot. The connection map is bounded, so each
// operation can expire leases, recompute priority and reschedule atomically.
export const presenceScript = `
local key, due = KEYS[1], KEYS[2]
local owner, op, id = ARGV[1], ARGV[2], ARGV[3]
local now = tonumber(ARGV[5])
if not now then
  local t = redis.call('TIME')
  now = t[1]*1000 + math.floor(t[2]/1000)
end
local raw = redis.call('GET', key)
if not raw and op ~= 'open' then
  if op == 'scan' then redis.call('ZREM',due,owner) end
  return nil
end
local s = raw and cjson.decode(raw) or {connections={},status='offline'}
local connections = s.connections
local count, expiredAt = 0, 0
for k,c in pairs(connections) do
  if c.expires <= now then
    expiredAt = math.max(expiredAt,c.expires)
    connections[k] = nil
  else
    count = count + 1
  end
end

local c = connections[id]
local touched = false
if op == 'open' then
  if count >= 12 then return 'limit' end
  -- A delayed sweep must not make a reconnect after grace look continuous.
  if count == 0 and now >= (s.grace or (expiredAt + 20000)) then s.status = 'offline' end
  c = {}
  connections[id] = c
  count = count + 1
elseif op == 'close' or op == 'update' or op == 'beat' then
  -- A late ping or a foreign connection ID can never recreate a lease.
  if not c then return nil end
end
if op == 'close' then
  connections[id] = nil
  count = count - 1
  expiredAt = now
  touched = true
elseif op == 'open' or op == 'update' or op == 'beat' then
  if op ~= 'beat' then
    local fields = cjson.decode(ARGV[4])
    c.visibility = fields.visibility
    c.surface = fields.surface
    c.platform = fields.client_platform or c.platform
    c.changed = now
  end
  c.expires = now + 70000
  touched = true
end

local status, surface = s.status, s.surface
local deadline
if count > 0 then
  s.grace = nil
  local best, rank, bestId = nil, 0, ''
  for k,v in pairs(connections) do
    local r = (v.visibility == 'visible' and 2 or 0) + (v.surface == 'chat' and 2 or 1)
    if r > rank or (r == rank and (v.changed > best.changed or (v.changed == best.changed and k > bestId))) then
      best, rank, bestId = v, r, k
    end
    deadline = math.min(deadline or v.expires,v.expires)
  end
  status = best.visibility == 'visible' and 'online' or 'away'
  surface, s.platform = best.surface, best.platform
  if touched and status == 'online' then s.active = now end
elseif status ~= 'offline' then
  -- Start grace at actual lease expiry even when a sweeper ran late.
  s.grace = s.grace or (expiredAt + 20000)
  if now >= s.grace then
    status, surface, s.grace = 'offline', nil, nil
  else
    deadline = s.grace
  end
end

local transition = status ~= s.status or surface ~= s.surface
local renew = count > 0 and now >= (s.renew or 0)
local dirty = touched or expiredAt > 0 or transition or renew
if dirty then s.updated = now end
s.status, s.surface = status, surface
if transition or renew then
  s.version = math.max(now,(s.version or 0)+1)
  s.pending = s.version
  s.renew = now + 120000
end
local notify = transition or renew or ((op == 'confirm' or op == 'open') and count > 0)
-- Eligibility was checked in PG by the delivery queue. Exactly one instance
-- claims this version. A newer transition must pass its own eligibility check.
local claimed = false
if op == 'claim' and s.pending and s.pending == tonumber(id) and (count > 0 or status == 'offline') then
  s.pending = nil
  s.sent = math.max(now,(s.sent or 0)+1)
  s.renew = now + 120000
  claimed, dirty = true, true
end
if dirty then
  redis.call('SET',key,cjson.encode(s),'EX',604800)
  if count > 0 then deadline = math.min(deadline,s.renew) end
  if deadline then redis.call('ZADD',due,deadline,owner)
  else redis.call('ZREM',due,owner) end
end
return cjson.encode({status=status,surface=surface,platform=s.platform,count=count,
  updated=s.updated,active=s.active,notify=notify and s.pending or nil,claimed=claimed,sent=s.sent})
`
