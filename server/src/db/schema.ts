// Postgres schema, applied on startup (every statement is idempotent).
// Embedded as a string so serverless bundles don't need to ship the .sql file.
export const SCHEMA_SQL = `
-- Social Media Planner schema (Postgres 14+)

create table if not exists workspaces (
  id text primary key,
  name text not null,
  tier text not null default 'free' check (tier in ('free', 'pro', 'company')),
  stripe_customer_id text unique,
  stripe_subscription_id text,
  grace_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists api_keys (
  id text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  hash text not null unique,
  label text not null,
  created_at timestamptz not null default now()
);

create table if not exists brands (
  id text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  name text not null,
  voice text,
  created_at timestamptz not null default now()
);
create index if not exists brands_workspace_idx on brands (workspace_id, created_at);

create table if not exists connected_accounts (
  id text primary key,
  brand_id text not null references brands(id) on delete cascade,
  platform text not null check (platform in ('instagram', 'facebook', 'youtube', 'tiktok', 'whatsapp')),
  external_id text not null,
  display_name text not null,
  access_token_enc text not null,
  refresh_token_enc text,
  token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (brand_id, platform, external_id)
);
create index if not exists accounts_external_idx on connected_accounts (platform, external_id);

create table if not exists posts (
  id text primary key,
  brand_id text not null references brands(id) on delete cascade,
  account_id text not null references connected_accounts(id) on delete cascade,
  text text not null,
  title text,
  media_url text,
  media_type text not null,
  privacy_level text,
  scheduled_at timestamptz,
  status text not null,
  external_id text,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists posts_due_idx on posts (status, scheduled_at);

create table if not exists inbound_messages (
  id text primary key,
  account_id text not null references connected_accounts(id) on delete cascade,
  conversation_id text not null,
  from_id text not null,
  from_name text,
  text text not null,
  received_at timestamptz not null
);
create index if not exists inbound_account_idx on inbound_messages (account_id, received_at desc);

-- OAuth 2.1 for the MCP server (Claude connector sign-in)
create table if not exists oauth_clients (
  client_id text primary key,
  info jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists oauth_codes (
  code_hash text primary key,
  client_id text not null references oauth_clients(client_id) on delete cascade,
  workspace_id text not null references workspaces(id) on delete cascade,
  code_challenge text not null,
  redirect_uri text not null,
  scopes text[] not null default '{}',
  resource text not null,
  expires_at timestamptz not null
);

create table if not exists oauth_tokens (
  token_hash text primary key,
  kind text not null check (kind in ('access', 'refresh')),
  client_id text not null references oauth_clients(client_id) on delete cascade,
  workspace_id text not null references workspaces(id) on delete cascade,
  scopes text[] not null default '{}',
  resource text not null,
  expires_at timestamptz not null,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists oauth_tokens_workspace_idx on oauth_tokens (workspace_id);
`;
