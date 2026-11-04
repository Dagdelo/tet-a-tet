%% SPDX-License-Identifier: AGPL-3.0-or-later

-module(tetatet_soundboard_voice_flags_tests).
-typing([eqwalizer]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

flags_true_test() ->
    Entry = entry(#{
        <<"self_deaf">> => true, <<"deaf">> => true, <<"mute">> => true, <<"suppress">> => true
    }),
    ?assertEqual(#{self_deaf => true, deaf => true, mute => true, suppress => true}, flags(Entry)).

flags_false_test() ->
    Entry = entry(#{
        <<"self_deaf">> => false, <<"deaf">> => false, <<"mute">> => false, <<"suppress">> => false
    }),
    ?assertEqual(#{self_deaf => false, deaf => false, mute => false, suppress => false}, flags(Entry)).

missing_flags_test() ->
    ?assertEqual(#{}, flags(entry(#{}))).

non_boolean_flags_test() ->
    Entry = entry(#{
        <<"self_deaf">> => <<"yes">>, <<"deaf">> => 1, <<"mute">> => null, <<"suppress">> => []
    }),
    ?assertEqual(#{}, flags(Entry)).

atom_flags_test() ->
    Entry = entry(#{self_deaf => true, deaf => false, mute => true, suppress => false}),
    ?assertEqual(#{self_deaf => true, deaf => false, mute => true, suppress => false}, flags(Entry)).

other_channel_test() ->
    ?assertEqual(#{voice_states => []}, roster(#{<<"user_id">> => 1, <<"channel_id">> => 11})).

routing_metadata_test() ->
    Entry = entry(#{<<"region_id">> => <<"region">>, <<"server_id">> => <<"server">>}),
    ?assertMatch(
        #{
            connection_id := <<"9001">>, user_id := <<"1">>, channel_id := <<"10">>,
            region_id := <<"region">>, server_id := <<"server">>
        },
        Entry
    ).

entry(Extra) ->
    VS = maps:merge(#{<<"user_id">> => 1, <<"channel_id">> => 10}, Extra),
    #{voice_states := [Entry]} = roster(VS),
    Entry.

roster(VS) ->
    guild_voice_server_state:local_voice_states_for_channel(
        <<"10">>, #{voice_states => #{<<"9001">> => VS}}
    ).

flags(Entry) ->
    maps:with([self_deaf, deaf, mute, suppress], Entry).

-endif.
