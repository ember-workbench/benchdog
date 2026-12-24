# frozen_string_literal: true

module Benchdog
  # Approval requests in memory: a change in a protected environment that waits for a second
  # person. An approval is a JSON hash with "id", "environment", "state", "requestedBy",
  # "requestedAt", "reason", "decidedBy", "decidedAt" (the time of the decision) and "change".
  class MemoryApprovalStore
    def initialize
      @items = {}
      @lock = Mutex.new
    end

    def create(approval)
      @lock.synchronize { @items[[approval["environment"], approval["id"]]] = Store.copy(approval) }
    end

    def get(environment, id) = @lock.synchronize { @items[[environment, id]]&.then { |a| Store.copy(a) } }

    # The requests of an environment, oldest first.
    def list(environment, state = nil)
      @lock.synchronize do
        found = @items.values.select { |a| a["environment"] == environment && (state.nil? || a["state"] == state) }
        Store.copy(found.sort_by { |a| a["requestedAt"] })
      end
    end

    # Moves a pending request to another state in one step. Gives nil when it is not pending.
    def decide(environment, id, decision)
      @lock.synchronize do
        item = @items[[environment, id]]
        next nil unless item && item["state"] == "pending"

        item.merge!(decision)
        Store.copy(item)
      end
    end

    def set_state(environment, id, state)
      @lock.synchronize { @items[[environment, id]]&.store("state", state) }
    end
  end

  # Tells the listeners in this process that an environment changed.
  class MemoryChangeFeed
    def initialize
      @listeners = Hash.new { |h, k| h[k] = [] }
      @lock = Mutex.new
    end

    # Returns a callable that removes the listener.
    def subscribe(environment, &listener)
      @lock.synchronize { @listeners[environment] << listener }
      -> { @lock.synchronize { @listeners[environment].delete(listener) } }
    end

    def publish(environment)
      @lock.synchronize { @listeners[environment].dup }.each(&:call)
    end
  end
end
