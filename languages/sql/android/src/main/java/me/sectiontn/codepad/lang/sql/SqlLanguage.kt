package me.sectiontn.codepad.lang.sql

import me.sectiontn.codepad.syntax.LanguageProvider

class SqlLanguage : LanguageProvider {
  override val id: String = "sql"
  override val languagePointer: Long get() = nativeLanguage()
  override val highlights: String = HIGHLIGHTS
  override val injections: String = INJECTIONS
  override val indents: String? = INDENTS
  override val indentTriggers: String? = INDENT_TRIGGERS
  override val completions: String? = COMPLETIONS

  private external fun nativeLanguage(): Long

  companion object {
    init {
      System.loadLibrary("codepad_lang_sql")
    }

    private val HIGHLIGHTS: String = """(invocation
  (object_reference
    name: (identifier) @function.call))

[
  (keyword_gist)
  (keyword_btree)
  (keyword_hash)
  (keyword_spgist)
  (keyword_gin)
  (keyword_brin)
  (keyword_array)
  (keyword_object_id)
] @function.call

((object_reference
  name: (identifier) @type) @_obj_ref
  (#not-has-parent? @_obj_ref invocation))

(cte
  (identifier) @type)

(relation
  alias: (identifier) @variable)

(field
  name: (identifier) @variable.member)

(column_definition
  name: (identifier) @variable.member)

(term
  alias: (identifier) @variable)

(term
  value: (cast
    name: (keyword_cast) @function.call
    parameter: (literal)?))

(literal) @string

(comment) @comment @spell

(marginalia) @comment

((literal) @number
  (#match? @number "^\\d+${'$'}"))

((literal) @number.float
  (#match? @number.float "^[-]?\\d*\\.\\d*${'$'}"))

(parameter) @variable.parameter

[
  (keyword_true)
  (keyword_false)
] @boolean

[
  (keyword_asc)
  (keyword_desc)
  (keyword_terminated)
  (keyword_escaped)
  (keyword_unsigned)
  (keyword_nulls)
  (keyword_last)
  (keyword_delimited)
  (keyword_replication)
  (keyword_auto_increment)
  (keyword_default)
  (keyword_collate)
  (keyword_concurrently)
  (keyword_engine)
  (keyword_always)
  (keyword_generated)
  (keyword_preceding)
  (keyword_following)
  (keyword_first)
  (keyword_current_timestamp)
  (keyword_immutable)
  (keyword_atomic)
  (keyword_parallel)
  (keyword_leakproof)
  (keyword_safe)
  (keyword_cost)
  (keyword_strict)
] @attribute

[
  (keyword_materialized)
  (keyword_recursive)
  (keyword_temp)
  (keyword_temporary)
  (keyword_unlogged)
  (keyword_external)
  (keyword_parquet)
  (keyword_csv)
  (keyword_rcfile)
  (keyword_textfile)
  (keyword_orc)
  (keyword_avro)
  (keyword_jsonfile)
  (keyword_sequencefile)
  (keyword_volatile)
] @keyword.modifier

[
  (keyword_case)
  (keyword_when)
  (keyword_then)
  (keyword_else)
] @keyword.conditional

[
  (keyword_select)
  (keyword_from)
  (keyword_where)
  (keyword_index)
  (keyword_join)
  (keyword_primary)
  (keyword_delete)
  (keyword_create)
  (keyword_show)
  (keyword_unload)
  (keyword_insert)
  (keyword_merge)
  (keyword_distinct)
  (keyword_replace)
  (keyword_update)
  (keyword_into)
  (keyword_overwrite)
  (keyword_matched)
  (keyword_values)
  (keyword_value)
  (keyword_attribute)
  (keyword_set)
  (keyword_left)
  (keyword_right)
  (keyword_outer)
  (keyword_inner)
  (keyword_full)
  (keyword_order)
  (keyword_partition)
  (keyword_group)
  (keyword_with)
  (keyword_without)
  (keyword_as)
  (keyword_having)
  (keyword_limit)
  (keyword_offset)
  (keyword_table)
  (keyword_tables)
  (keyword_key)
  (keyword_references)
  (keyword_foreign)
  (keyword_constraint)
  (keyword_force)
  (keyword_use)
  (keyword_include)
  (keyword_for)
  (keyword_if)
  (keyword_exists)
  (keyword_column)
  (keyword_columns)
  (keyword_cross)
  (keyword_lateral)
  (keyword_natural)
  (keyword_alter)
  (keyword_drop)
  (keyword_add)
  (keyword_view)
  (keyword_end)
  (keyword_is)
  (keyword_using)
  (keyword_between)
  (keyword_window)
  (keyword_no)
  (keyword_data)
  (keyword_type)
  (keyword_rename)
  (keyword_to)
  (keyword_schema)
  (keyword_owner)
  (keyword_authorization)
  (keyword_all)
  (keyword_any)
  (keyword_some)
  (keyword_returning)
  (keyword_begin)
  (keyword_commit)
  (keyword_rollback)
  (keyword_transaction)
  (keyword_only)
  (keyword_like)
  (keyword_similar)
  (keyword_over)
  (keyword_change)
  (keyword_modify)
  (keyword_after)
  (keyword_before)
  (keyword_range)
  (keyword_rows)
  (keyword_groups)
  (keyword_exclude)
  (keyword_current)
  (keyword_ties)
  (keyword_others)
  (keyword_zerofill)
  (keyword_format)
  (keyword_fields)
  (keyword_row)
  (keyword_sort)
  (keyword_compute)
  (keyword_comment)
  (keyword_location)
  (keyword_cached)
  (keyword_uncached)
  (keyword_lines)
  (keyword_stored)
  (keyword_virtual)
  (keyword_partitioned)
  (keyword_analyze)
  (keyword_explain)
  (keyword_verbose)
  (keyword_truncate)
  (keyword_rewrite)
  (keyword_optimize)
  (keyword_vacuum)
  (keyword_cache)
  (keyword_language)
  (keyword_called)
  (keyword_conflict)
  (keyword_declare)
  (keyword_filter)
  (keyword_function)
  (keyword_input)
  (keyword_name)
  (keyword_oid)
  (keyword_oids)
  (keyword_precision)
  (keyword_regclass)
  (keyword_regnamespace)
  (keyword_regproc)
  (keyword_regtype)
  (keyword_restricted)
  (keyword_return)
  (keyword_returns)
  (keyword_separator)
  (keyword_setof)
  (keyword_stable)
  (keyword_support)
  (keyword_tblproperties)
  (keyword_trigger)
  (keyword_unsafe)
  (keyword_admin)
  (keyword_connection)
  (keyword_cycle)
  (keyword_database)
  (keyword_encrypted)
  (keyword_increment)
  (keyword_logged)
  (keyword_none)
  (keyword_owned)
  (keyword_password)
  (keyword_reset)
  (keyword_role)
  (keyword_sequence)
  (keyword_start)
  (keyword_restart)
  (keyword_tablespace)
  (keyword_split)
  (keyword_tablets)
  (keyword_until)
  (keyword_user)
  (keyword_valid)
  (keyword_action)
  (keyword_definer)
  (keyword_invoker)
  (keyword_security)
  (keyword_extension)
  (keyword_version)
  (keyword_out)
  (keyword_inout)
  (keyword_variadic)
  (keyword_ordinality)
  (keyword_session)
  (keyword_isolation)
  (keyword_level)
  (keyword_serializable)
  (keyword_repeatable)
  (keyword_read)
  (keyword_write)
  (keyword_committed)
  (keyword_uncommitted)
  (keyword_deferrable)
  (keyword_names)
  (keyword_zone)
  (keyword_immediate)
  (keyword_deferred)
  (keyword_constraints)
  (keyword_snapshot)
  (keyword_characteristics)
  (keyword_off)
  (keyword_follows)
  (keyword_precedes)
  (keyword_each)
  (keyword_instead)
  (keyword_of)
  (keyword_initially)
  (keyword_old)
  (keyword_new)
  (keyword_referencing)
  (keyword_statement)
  (keyword_execute)
  (keyword_procedure)
  (keyword_copy)
  (keyword_delimiter)
  (keyword_encoding)
  (keyword_escape)
  (keyword_force_not_null)
  (keyword_force_null)
  (keyword_force_quote)
  (keyword_freeze)
  (keyword_header)
  (keyword_match)
  (keyword_program)
  (keyword_quote)
  (keyword_stdin)
  (keyword_extended)
  (keyword_main)
  (keyword_plain)
  (keyword_storage)
  (keyword_compression)
  (keyword_duplicate)
] @keyword

(keyword_while) @keyword.repeat

[
  (keyword_restrict)
  (keyword_unbounded)
  (keyword_unique)
  (keyword_cascade)
  (keyword_delayed)
  (keyword_high_priority)
  (keyword_low_priority)
  (keyword_ignore)
  (keyword_nothing)
  (keyword_check)
  (keyword_option)
  (keyword_local)
  (keyword_cascaded)
  (keyword_wait)
  (keyword_nowait)
  (keyword_metadata)
  (keyword_incremental)
  (keyword_bin_pack)
  (keyword_noscan)
  (keyword_stats)
  (keyword_statistics)
  (keyword_maxvalue)
  (keyword_minvalue)
] @keyword.modifier

[
  (keyword_int)
  (keyword_null)
  (keyword_boolean)
  (keyword_binary)
  (keyword_varbinary)
  (keyword_image)
  (keyword_bit)
  (keyword_inet)
  (keyword_character)
  (keyword_smallserial)
  (keyword_serial)
  (keyword_bigserial)
  (keyword_smallint)
  (keyword_mediumint)
  (keyword_bigint)
  (keyword_tinyint)
  (keyword_decimal)
  (keyword_float)
  (keyword_double)
  (keyword_numeric)
  (keyword_real)
  (double)
  (keyword_money)
  (keyword_smallmoney)
  (keyword_char)
  (keyword_nchar)
  (keyword_varchar)
  (keyword_nvarchar)
  (keyword_varying)
  (keyword_text)
  (keyword_string)
  (keyword_uuid)
  (keyword_json)
  (keyword_jsonb)
  (keyword_xml)
  (keyword_bytea)
  (keyword_enum)
  (keyword_date)
  (keyword_datetime)
  (keyword_time)
  (keyword_datetime2)
  (keyword_datetimeoffset)
  (keyword_smalldatetime)
  (keyword_timestamp)
  (keyword_timestamptz)
  (keyword_geometry)
  (keyword_geography)
  (keyword_box2d)
  (keyword_box3d)
  (keyword_interval)
] @type.builtin

[
  (keyword_in)
  (keyword_and)
  (keyword_or)
  (keyword_not)
  (keyword_by)
  (keyword_on)
  (keyword_do)
  (keyword_union)
  (keyword_except)
  (keyword_intersect)
] @keyword.operator

[
  "+"
  "-"
  "*"
  "/"
  "%"
  "^"
  ":="
  "="
  "<"
  "<="
  "!="
  ">="
  ">"
  "<>"
  (op_other)
  (op_unary_other)
] @operator

[
  "("
  ")"
] @punctuation.bracket

[
  ";"
  ","
  "."
] @punctuation.delimiter
"""
    private val INJECTIONS: String = """((comment) @injection.content
  (#set! injection.language "comment"))

((marginalia) @injection.content
  (#set! injection.language "comment"))
"""
    private val INDENTS: String = """[
  (select)
  (cte)
  (column_definitions)
  (case)
  (subquery)
  (insert)
  (when_clause)
] @indent.begin

(block
  (keyword_begin)) @indent.begin

(column_definitions
  ")" @indent.branch)

(subquery
  ")" @indent.branch)

(cte
  ")" @indent.branch)

[
  (keyword_end)
  (keyword_values)
  (keyword_into)
] @indent.branch

(keyword_end) @indent.end
"""
    private val INDENT_TRIGGERS: String = """)
end	i
into	i
values	i
(	o	)
[	o	]
keyword_begin	oi	end
keyword_case	oi	end"""
    private val COMPLETIONS: String = """action
add
admin
after
all
alter
always
analyze
and
any
array
as
asc
atomic
attribute
authorization
auto_increment
avg
avro
before
begin
between
bigint
bigserial
bin_pack
binary
bit
boolean
box2d
box3d
brin
btree
by
bytea
cache
cached
called
cascade
cascaded
case
cast
change
char
character
characteristics
check
coalesce
collate
column
columns
comment
commit
committed
compression
compute
concurrently
conflict
connection
constraint
constraints
copy
cost
count
create
cross
csv
current
current_role
current_timestamp
current_user
cycle
data
database
date
datetime
datetime2
datetimeoffset
decimal
declare
default
deferrable
deferred
definer
delayed
delete
delimited
delimiter
desc
disable
distinct
do
double
drop
duplicate
each
else
enable
encoding
encrypted
end
engine
enum
escape
escaped
except
exclude
execute
exists
explain
extended
extension
external
false
fetch
fields
filter
first
float
float4
float8
following
follows
for
force
force_not_null
force_null
force_quote
foreign
format
freeze
from
full
function
generated
geography
geometry
gin
gist
grant
group
groups
hash
having
header
high_priority
if
ignore
ilike
image
immediate
immutable
in
include
increment
incremental
index
inet
initially
inner
inout
input
insert
instead
int
int1
int2
int3
int4
int8
integer
intersect
interval
into
invoker
is
isolation
join
json
jsonb
jsonfile
key
language
last
lateral
leakproof
left
level
like
limit
lines
local
location
logged
low_priority
main
match
matched
materialized
max
maxvalue
mediumint
merge
metadata
min
minvalue
modify
money
name
names
natural
nchar
new
no
none
noscan
not
nothing
nowait
null
nulls
numeric
nvarchar
object_id
of
off
offset
oid
oids
old
on
only
optimize
option
or
orc
order
ordinality
others
out
outer
over
overwrite
owned
owner
parallel
parquet
partition
partitioned
password
permissive
plain
policy
precedes
preceding
precision
primary
procedure
program
public
quote
range
rcfile
read
real
recursive
references
referencing
refresh
regclass
regexp
regnamespace
regproc
regtype
rename
repeatable
replace
replication
reset
restart
restrict
restricted
restrictive
return
returning
returns
revoke
rewrite
right
rlike
role
rollback
row
rows
safe
schema
security
select
separator
sequence
sequencefile
serial
serial2
serial4
serial8
serializable
session
session_user
set
setof
show
similar
smalldatetime
smallint
smallmoney
smallserial
snapshot
some
sort
spgist
split
stable
start
statement
statistics
stats
stdin
storage
stored
strict
string
sum
support
table
tables
tablespace
tablets
tblproperties
temp
temporary
terminated
text
textfile
then
ties
time
timestamp
timestamptz
tinyint
to
transaction
trigger
true
truncate
type
unbounded
uncached
uncommitted
union
unique
unload
unlogged
unsafe
unsigned
until
update
use
user
using
uuid
vacuum
valid
value
values
varbinary
varchar
variadic
varying
verbose
version
view
virtual
volatile
wait
when
where
while
window
with
without
write
xml
zerofill
zone
names	identifier	parameter
after	."""
  }
}
