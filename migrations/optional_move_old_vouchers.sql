-- OPTIONAL. Run AFTER you have moved your requesters into their departments.
-- Moves old "Unassigned" vouchers to each requester's current department, so users can see them.
update public.vouchers v
   set department_id = r.department_id
  from public.requesters r
 where v.requester_id = r.id
   and v.department_id = (select id from public.departments where name_lower = 'unassigned');
