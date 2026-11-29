alter table conversations add constraint conversations_support_scope_unique unique(id,client_id);
create table business_support_notes (
 id uuid primary key default gen_random_uuid(),
 client_id uuid not null references clients(id) on delete cascade,
 conversation_id uuid not null,
 author_user_id uuid references users(id) on delete set null,
 body text not null check(length(body) between 1 and 2000),
 created_at timestamptz not null default now(),
 foreign key(conversation_id,client_id) references conversations(id,client_id) on delete cascade
);
create index business_support_notes_conversation_idx on business_support_notes(client_id,conversation_id,created_at desc);
